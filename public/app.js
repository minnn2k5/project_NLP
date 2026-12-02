/* Giao diện web tĩnh (không cần build) cho API FastAPI trong index.py.
 * Mọi nội dung do người dùng / mô hình LLM sinh ra đều được chèn bằng textContent
 * (hàm h()) để tránh XSS; chỉ các chuỗi hằng số tĩnh mới dùng innerHTML. */
(() => {
'use strict';

// ------------------------------------------------------------------ tiện ích DOM
const $ = (sel, root = document) => root.querySelector(sel);

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'html') el.innerHTML = v; // CHỈ dùng cho chuỗi tĩnh do lập trình viên viết
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

function toast(msg, isErr = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (isErr ? ' err' : '');
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.hidden = true; }, isErr ? 6000 : 3500);
}

// "**đậm**" và "*nghiêng*" đã được escape trước khi thay -> an toàn để dùng innerHTML
function mdLite(text) {
  const esc = String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return esc.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\*(.+?)\*/g, '<em>$1</em>');
}

const riskBadge = (lvl) => h('span', { class: 'badge ' + (lvl === 'RED' ? 'b-red' : lvl === 'YELLOW' ? 'b-yellow' : 'b-gray') }, lvl || '—');
const statusBadge = (st) => st === 'APPROVED' ? h('span', { class: 'badge b-green' }, '✓ Đã chấp thuận')
  : st === 'MODIFIED' ? h('span', { class: 'badge b-green' }, '✎ Đã chỉnh sửa')
  : st === 'REJECTED' ? h('span', { class: 'badge b-red' }, '✕ Đã từ chối')
  : h('span', { class: 'badge b-gray' }, '⏳ Chờ xem xét');
const isPending = (p) => p.hitl_status === 'PENDING' || p.hitl_status === 'PENDING_REVIEW';

// ------------------------------------------------------------------ trạng thái
const state = {
  config: null,
  domain: 'rental',
  perspective: 'party_b',
  files: [],            // {name, size, text, warning, loading}
  text: '',             // toàn văn hợp đồng đang soạn
  sample: '',
  samples: [],
  pkg: null,
  analyzedText: '',
  meta: null,
  open: new Set(),
  busy: false,
  chat: [{ role: 'bot', content: 'Xin chào! Tôi là Trợ lý Cố vấn Pháp lý AI. Tôi có thể hỗ trợ giải đáp thắc mắc về các điều khoản hợp đồng hoặc tư vấn quyền lợi pháp luật theo quy định hiện hành.' }],
};

const ACCESS_KEY = 'legal_access_code';
const getCode = () => { try { return sessionStorage.getItem(ACCESS_KEY) || ''; } catch { return ''; } };
const setCode = (v) => { try { sessionStorage.setItem(ACCESS_KEY, v); } catch { /* bỏ qua */ } };

async function api(path, { method = 'GET', body, form } = {}) {
  const headers = {};
  const code = getCode();
  if (code) headers['X-Access-Code'] = encodeURIComponent(code);
  let payload;
  if (form) payload = form;
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  let res;
  try {
    res = await fetch(path, { method, headers, body: payload });
  } catch {
    throw new Error('Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại.');
  }
  let data = null;
  try { data = await res.json(); } catch { /* không phải JSON */ }
  if (res.status === 401) { $('#access-banner').hidden = false; }
  if (!res.ok) {
    let detail = data && data.detail;
    if (Array.isArray(detail)) detail = detail.map((d) => d.msg).join('; ');
    if (res.status === 413) detail = detail || 'Tệp quá lớn (giới hạn của Vercel ~4.5 MB mỗi request).';
    if (res.status === 504) detail = 'Quá thời gian xử lý (timeout). Thử hợp đồng ngắn hơn.';
    throw new Error(detail || `Lỗi máy chủ (${res.status}).`);
  }
  return data;
}

// ------------------------------------------------------------------ điều hướng
const ROUTES = {
  home: { title: 'ỨNG DỤNG DOCUMENT AI & HYBRID RAG TRONG RÀ SOÁT RỦI RO HỢP ĐỒNG', render: renderHome },
  docs: { title: 'TÀI LIỆU KỸ THUẬT & BÁO CÁO THỰC NGHIỆM ĐỊNH LƯỢNG', render: renderDocs },
  chat: { title: 'TRỢ LÝ THAM VẤN PHÁP LÝ & ĐÀM PHÁN HỢP ĐỒNG AI', render: renderChat },
  rules: { title: 'CƠ SỞ TRI THỨC PHÁP LÝ ĐÓNG KÍN (VBPL.VN)', render: renderRules },
};

function currentRoute() {
  const key = (location.hash.replace(/^#\/?/, '') || 'home');
  return ROUTES[key] ? key : 'home';
}

function route() {
  const key = currentRoute();
  document.querySelectorAll('.nav-btn').forEach((a) => a.classList.toggle('active', a.dataset.route === key));
  $('#topbar-title').textContent = ROUTES[key].title;
  $('#sidebar').classList.remove('open');
  ROUTES[key].render();
  window.scrollTo(0, 0);
}

const view = () => $('#view');
const sectionBar = (t) => h('div', { class: 'section-bar' }, t);
const hero = (pill, title, desc, stats) => h('div', { class: 'hero' },
  h('div', null, h('span', { class: 'hero-pill' }, pill), h('h2', null, title), h('p', null, desc)),
  stats && h('div', { class: 'hero-stats' }, stats.map(([v, l]) => h('div', { class: 'hero-stat' }, h('b', null, v), h('span', null, l)))));

// ------------------------------------------------------------------ trang chủ: rà soát
function renderHome() {
  const domainSel = h('select', { id: 'domain', onchange: async (e) => {
    state.domain = e.target.value; state.sample = ''; await loadSamples(); renderHome();
  } },
    h('option', { value: 'rental' }, '🏠 Hợp đồng Thuê nhà & Phòng trọ'),
    h('option', { value: 'employment' }, '💼 Hợp đồng Lao động & Thử việc'));
  domainSel.value = state.domain;

  const perspSel = h('select', { id: 'persp', onchange: (e) => { state.perspective = e.target.value; } },
    h('option', { value: 'party_b' }, 'Bên B (Người thuê / Người lao động - Bảo vệ tối đa)'),
    h('option', { value: 'party_a' }, 'Bên A (Chủ nhà / Doanh nghiệp - Tuân thủ pháp luật)'),
    h('option', { value: 'neutral' }, 'Trung lập (Trọng tài khách quan)'));
  perspSel.value = state.perspective;

  const fileInput = h('input', { type: 'file', id: 'file-input', multiple: true, hidden: true,
    accept: '.pdf,.docx,.png,.jpg,.jpeg,.webp,.txt,.md', onchange: (e) => { addFiles([...e.target.files]); e.target.value = ''; } });
  const drop = h('div', { class: 'drop', id: 'drop', onclick: () => fileInput.click() },
    h('div', null, '📎 Kéo thả hoặc bấm để chọn tệp (.pdf, .docx, .png, .jpg, .txt)'),
    h('div', { class: 'hint' }, `Tối đa ${state.config?.max_files || 7} tệp, mỗi tệp ≤ ${state.config?.max_upload_mb || 4} MB. Ảnh lớn sẽ tự được nén trước khi gửi.`));
  ['dragover', 'dragenter'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', (e) => addFiles([...e.dataTransfer.files]));

  const sampleSel = h('select', { id: 'sample', onchange: (e) => pickSample(e.target.value) },
    h('option', { value: '' }, '(Không chọn)'),
    state.samples.map((n) => h('option', { value: n }, n)));
  sampleSel.value = state.sample;

  const textarea = h('textarea', { id: 'contract-text', placeholder: 'Dán toàn văn hợp đồng vào đây, hoặc tải tệp / chọn hợp đồng mẫu ở trên…',
    oninput: (e) => { state.text = e.target.value; } });
  textarea.value = state.text;

  const analyzeBtn = h('button', { class: 'btn btn-primary', id: 'analyze-btn', onclick: runAnalyze },
    '🚀 Bắt đầu Rà soát Hợp đồng (Chạy trọn Pipeline 5 Tầng)');

  view().replaceChildren(
    hero('LEGALTECH AI PIPELINE', 'Ứng Dụng Document AI & Hybrid RAG Rà Soát Rủi Ro & Đề Xuất Điều Khoản Hợp Đồng',
      'Hệ thống tự động rà soát rủi ro và đề xuất điều khoản hợp đồng dân sự, lao động tiếng Việt dựa trên Document AI và Hybrid Legal RAG.',
      [['124', 'Mẫu kiểm thử'], ['44+', 'Quy tắc luật'], ['95.7%', 'F1-Score']]),
    sectionBar('⚙️ Thiết lập thông số rà soát hợp đồng'),
    h('div', { class: 'card grid2' },
      h('div', null, h('label', { class: 'field', for: 'domain' }, '📋 Lĩnh vực hợp đồng'), domainSel),
      h('div', null, h('label', { class: 'field', for: 'persp' }, '🛡️ Góc nhìn bảo vệ quyền lợi'), perspSel)),
    sectionBar('📤 Nạp văn bản hợp đồng cần thẩm định'),
    h('div', { class: 'card' },
      h('div', { class: 'grid2' },
        h('div', null, drop, fileInput, h('div', { class: 'chips', id: 'chips' })),
        h('div', null,
          h('label', { class: 'field', for: 'sample' }, `Hoặc chọn hợp đồng mẫu thực nghiệm (${state.samples.length} tệp có sẵn):`), sampleSel)),
      h('label', { class: 'field', for: 'contract-text', style: 'margin-top:14px' }, '👁️ Toàn văn hợp đồng (có thể chỉnh sửa trực tiếp):'),
      textarea,
      h('div', { class: 'hint', id: 'char-hint' })),
    h('div', { class: 'row' }, analyzeBtn, h('span', { class: 'hint', id: 'analyze-hint' })),
    h('div', { id: 'results' }));

  renderChips();
  renderResults();
}

async function loadSamples() {
  try {
    const r = await api(`/api/samples?domain=${state.domain}`);
    state.samples = r.files;
  } catch { state.samples = []; }
}

async function pickSample(name) {
  state.sample = name;
  if (!name) return;
  try {
    const r = await api(`/api/samples/${state.domain}/${encodeURIComponent(name)}`);
    state.files = [];
    setText(r.text);
    renderChips();
    toast(`Đã nạp hợp đồng mẫu ${name}`);
  } catch (e) { toast(e.message, true); }
}

function setText(t) {
  state.text = t;
  const ta = $('#contract-text');
  if (ta) ta.value = t;
  const hint = $('#char-hint');
  if (hint) hint.textContent = t ? `${t.length.toLocaleString('vi-VN')} ký tự` : '';
}

function recomputeText() {
  const ok = state.files.filter((f) => f.text);
  const joined = ok.map((f, i) => (state.files.length > 1
    ? `=== [TÀI LIỆU / PHỤ LỤC ${i + 1}: ${f.name}] ===\n${f.text}` : f.text)).join('\n\n').trim();
  setText(joined);
}

function renderChips() {
  const box = $('#chips');
  if (!box) return;
  box.replaceChildren(...state.files.map((f, i) => h('span', { class: 'chip' + (f.warning ? ' warn' : '') },
    `📄 ${f.name} (${(f.size / 1024).toFixed(1)} KB)`,
    f.loading ? ' · đang đọc…' : '', f.warning ? ' · ' + f.warning : '',
    h('button', { title: 'Bỏ tệp này', onclick: () => { state.files.splice(i, 1); recomputeText(); renderChips(); } }, '✕'))));
}

async function compressImage(file, maxSide = 2200, quality = 0.85) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', quality));
  return new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' });
}

async function addFiles(list) {
  const maxFiles = state.config?.max_files || 7;
  const maxBytes = (state.config?.max_upload_mb || 4) * 1024 * 1024;
  state.sample = '';
  const sel = $('#sample'); if (sel) sel.value = '';
  for (const original of list) {
    if (state.files.length >= maxFiles) { toast(`Chỉ nhận tối đa ${maxFiles} tệp.`, true); break; }
    let file = original;
    const entry = { name: original.name, size: original.size, text: '', warning: '', loading: true };
    state.files.push(entry);
    renderChips();
    try {
      if (/\.(png|jpe?g|webp)$/i.test(file.name) && file.size > 1.5 * 1024 * 1024) {
        try { file = await compressImage(file); } catch { /* giữ ảnh gốc */ }
      }
      if (file.size > maxBytes) throw new Error(`Tệp lớn hơn ${state.config?.max_upload_mb || 4} MB (giới hạn của Vercel).`);
      const form = new FormData();
      form.append('file', file, file.name);
      const r = await api('/api/extract', { method: 'POST', form });
      entry.text = r.text;
      entry.warning = r.warning || (r.text ? '' : 'không đọc được nội dung');
    } catch (e) {
      entry.warning = e.message;
    }
    entry.loading = false;
    recomputeText();
    renderChips();
  }
}

async function runAnalyze() {
  const text = (state.text || '').trim();
  if (!text) { toast('Vui lòng tải tệp, dán nội dung hoặc chọn hợp đồng mẫu trước khi rà soát.', true); return; }
  if (state.files.some((f) => f.loading)) { toast('Đang đọc tệp, vui lòng chờ giây lát…', true); return; }
  const btn = $('#analyze-btn');
  const hint = $('#analyze-hint');
  btn.disabled = true;
  btn.replaceChildren(h('span', { class: 'spinner' }), 'Đang thực thi quy trình 5 tầng (Document AI → RAG → NLI → Critic → Redlining)…');
  hint.textContent = '';
  try {
    const r = await api('/api/analyze', { method: 'POST', body: { text, domain: state.domain, perspective: state.perspective } });
    state.pkg = r.package;
    state.meta = { mode: r.mode, elapsed: r.elapsed_seconds, clauses: r.clause_count };
    state.analyzedText = text;
    state.open = new Set(r.package.proposals.filter(isPending).map((p) => p.proposal_id));
    toast(`✅ Đã hoàn tất rà soát trong ${r.elapsed_seconds} giây!`);
    updateSidebar();
    renderResults();
    const res = $('#results'); if (res) res.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (e) {
    toast(e.message, true);
    hint.textContent = e.message;
  } finally {
    btn.disabled = false;
    btn.textContent = '🚀 Bắt đầu Rà soát Hợp đồng (Chạy trọn Pipeline 5 Tầng)';
  }
}

// ------------------------------------------------------------------ kết quả + HITL
let assembleSeq = 0;

function renderResults() {
  const box = $('#results');
  if (!box) return;
  const pkg = state.pkg;
  if (!pkg) { box.replaceChildren(); return; }
  const red = pkg.proposals.filter((p) => p.risk_level === 'RED').length;
  const yellow = pkg.proposals.filter((p) => p.risk_level === 'YELLOW').length;
  const pending = pkg.proposals.filter(isPending).length;

  const kpi = (label, val) => h('div', { class: 'kpi' }, h('span', null, label), h('b', null, val));
  const parts = [
    sectionBar('📊 Bảng tổng hợp rủi ro hợp đồng & Trạng thái thẩm định'),
    h('div', { class: 'kpis' },
      kpi('Điểm an toàn hợp đồng', `${pkg.safety_score} / 10.0`),
      kpi('Tổng số rủi ro phát hiện', pkg.total_risks_found),
      kpi('Lỗi ĐỎ (Vô hiệu / Trái luật)', red),
      kpi('Lỗi VÀNG (Bất bình đẳng)', yellow)),
    h('div', { class: 'verdict' }, h('b', null, 'Kết luận tổng quan của Cố vấn: '), `${pkg.verdict} — ${pkg.executive_summary}`),
  ];

  if (state.meta) {
    const modeTxt = state.meta.mode === 'llm'
      ? 'Phân tích bằng mô hình LLM + bộ quy tắc'
      : 'Chạy chế độ rule-based (chưa cấu hình khóa API LLM trên máy chủ nên không dùng LLM)';
    parts.push(h('div', { class: 'hint' }, `${modeTxt} · ${state.meta.clauses} điều khoản · ${state.meta.elapsed}s`));
  }

  if (pkg.proposals.length) {
    parts.push(h('div', { class: 'table-wrap card' }, h('table', { class: 'lms' },
      h('thead', null, h('tr', null, h('th', { class: 'c', style: 'width:50px' }, 'STT'), h('th', null, 'Tên điều khoản rủi ro'),
        h('th', null, 'Căn cứ pháp lý viện dẫn'), h('th', { class: 'c' }, 'Mức độ'), h('th', { class: 'c' }, 'Trạng thái thẩm định'))),
      h('tbody', null, pkg.proposals.map((p, i) => h('tr', null,
        h('td', { class: 'c' }, i + 1), h('td', null, h('b', null, p.rule_name)), h('td', null, p.statutory_citation),
        h('td', { class: 'c' }, riskBadge(p.risk_level)), h('td', { class: 'c' }, statusBadge(p.hitl_status))))))));

    parts.push(h('h3', null, '📝 Chi tiết đề xuất Redline & thẩm định từng điều khoản'));
    if (pending) parts.push(h('div', null, h('button', { class: 'btn', onclick: () => doHitl('BULK_APPROVE') },
      `⚡ Phê duyệt nhanh toàn bộ ${pending} đề xuất còn lại (Bulk Accept)`)));
    pkg.proposals.forEach((p) => parts.push(proposalCard(p)));
  }

  parts.push(h('h3', null, '📥 Xuất bản hợp đồng hoàn thiện sau khi thẩm định'));
  parts.push(h('textarea', { id: 'final-text', readonly: true, placeholder: 'Đang lắp ráp hợp đồng…' }));
  parts.push(h('div', { class: 'row' },
    h('button', { class: 'btn btn-primary', onclick: downloadFinal }, '📥 Tải xuống hợp đồng hoàn thiện (.txt)'),
    h('button', { class: 'btn', onclick: copyFinal }, '📋 Sao chép')));

  box.replaceChildren(...parts);
  refreshFinal();
}

function proposalCard(p) {
  const symbol = p.hitl_status === 'APPROVED' ? '✓ [ĐÃ CHẤP THUẬN]' : p.hitl_status === 'MODIFIED' ? '✎ [ĐÃ CHỈNH SỬA]'
    : p.hitl_status === 'REJECTED' ? '✕ [ĐÃ TỪ CHỐI]' : '⏳ [CHỜ DUYỆT]';
  const det = h('details', { class: 'prop', ...(state.open.has(p.proposal_id) ? { open: true } : {}) },
    h('summary', null, `${symbol} (${p.risk_level}) ${p.rule_name} — ${p.statutory_citation}`));
  det.addEventListener('toggle', () => { det.open ? state.open.add(p.proposal_id) : state.open.delete(p.proposal_id); });

  const body = h('div', { class: 'prop-body' },
    h('div', { class: 'prop-meta' }, h('b', null, 'Mã đề xuất: '), h('code', null, p.proposal_id), ' | ', h('b', null, 'Căn cứ pháp lý: '), h('i', null, p.statutory_citation),
      p.reference_url && [' | ', h('a', { href: p.reference_url, target: '_blank', rel: 'noopener noreferrer' }, 'Tra cứu vbpl.vn')]),
    h('div', { class: 'prop-pad' },
      h('div', { class: 'diff-label', style: 'color:#CF222E' }, '– CÂU VĂN GỐC TRONG HỢP ĐỒNG:'),
      h('div', { class: 'diff-orig' }, p.original_clause),
      h('div', { class: 'diff-label', style: 'color:#1A7F37' }, '+ ĐỀ XUẤT SỬA ĐỔI (REDLINE AMENDMENT):'),
      h('div', { class: 'diff-prop' }, p.proposed_clause),
      p.user_custom_clause && [h('div', { class: 'diff-label' }, '✎ BẠN ĐÃ TỰ SOẠN LẠI:'), h('div', { class: 'diff-prop' }, p.user_custom_clause)],
      h('div', { class: 'script' }, h('b', null, '💬 Kịch bản đàm phán lịch thiệp: '), `"${p.negotiation_script}"`),
      p.compromise_option && h('div', { class: 'hint' }, 'Phương án nhượng bộ: ' + p.compromise_option),
      actionBar(p)));
  det.append(body);
  return det;
}

function actionBar(p) {
  if (isPending(p)) {
    const modifyBox = h('div', { class: 'modify-box', hidden: true },
      h('textarea', { id: `mod-${p.proposal_id}`, placeholder: 'Nhập điều khoản bạn muốn dùng thay thế…' }),
      h('div', { class: 'prop-actions' },
        h('button', { class: 'btn btn-primary btn-sm', onclick: () => {
          const v = $(`#mod-${p.proposal_id}`).value.trim();
          if (!v) { toast('Hãy nhập nội dung điều khoản thay thế.', true); return; }
          doHitl('MODIFY', p.proposal_id, v);
        } }, 'Lưu chỉnh sửa')));
    return h('div', null,
      h('div', { class: 'prop-actions' },
        h('button', { class: 'btn btn-primary btn-sm', onclick: () => doHitl('APPROVE', p.proposal_id) }, '✓ Chấp thuận (Accept)'),
        h('button', { class: 'btn btn-sm', onclick: () => { modifyBox.hidden = !modifyBox.hidden; } }, '✎ Tự chỉnh sửa'),
        h('button', { class: 'btn btn-danger btn-sm', onclick: () => doHitl('REJECT', p.proposal_id) }, '✕ Từ chối (Reject)'),
        h('span', { class: 'hint' }, 'Áp dụng sửa đổi này vào bản hợp đồng hoàn thiện.')),
      modifyBox);
  }
  const msg = p.hitl_status === 'APPROVED' ? 'Bạn đã chấp thuận áp dụng điều khoản sửa đổi này.'
    : p.hitl_status === 'MODIFIED' ? 'Bạn đã tự chỉnh sửa điều khoản này.' : 'Bạn đã từ chối sửa đổi, giữ nguyên câu văn gốc.';
  return h('div', { class: 'prop-actions' }, statusBadge(p.hitl_status), h('span', { class: 'hint' }, msg),
    h('button', { class: 'btn btn-sm', onclick: () => doHitl('UNDO', p.proposal_id) }, '↺ Hoàn tác'));
}

async function doHitl(action, proposalId, customClause) {
  if (state.busy) return;
  state.busy = true;
  try {
    const r = await api('/api/hitl', { method: 'POST', body: { package: state.pkg, action, proposal_id: proposalId, custom_clause: customClause } });
    state.pkg = r.package;
    if (action === 'UNDO' || action === 'MODIFY') state.open.add(proposalId);
    else if (proposalId) state.open.delete(proposalId);
    updateSidebar();
    renderResults();
  } catch (e) {
    toast(e.message, true);
  } finally {
    state.busy = false;
  }
}

async function refreshFinal() {
  const seq = ++assembleSeq;
  try {
    const r = await api('/api/assemble', { method: 'POST', body: { text: state.analyzedText, package: state.pkg } });
    if (seq !== assembleSeq) return; // đã có yêu cầu mới hơn
    state.finalText = r.final_text;
    const ta = $('#final-text'); if (ta) ta.value = r.final_text;
  } catch (e) { toast(e.message, true); }
}

function downloadFinal() {
  const blob = new Blob([state.finalText || ''], { type: 'text/plain;charset=utf-8' });
  const a = h('a', { href: URL.createObjectURL(blob), download: 'hop_dong_hoan_thien_redline.txt' });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

async function copyFinal() {
  try { await navigator.clipboard.writeText(state.finalText || ''); toast('Đã sao chép hợp đồng hoàn thiện.'); }
  catch { toast('Trình duyệt không cho phép sao chép tự động.', true); }
}

function updateSidebar() {
  const card = $('#side-result');
  const pkg = state.pkg;
  if (!pkg) { card.className = 'side-card'; card.textContent = 'Chưa nạp hợp đồng rà soát'; return; }
  const red = pkg.proposals.filter((p) => p.risk_level === 'RED').length;
  const yellow = pkg.proposals.filter((p) => p.risk_level === 'YELLOW').length;
  const done = pkg.proposals.filter((p) => !isPending(p)).length;
  card.className = 'side-card filled';
  card.replaceChildren(
    h('div', { class: 'side-score' }, h('span', null, 'Điểm an toàn:'), h('b', null, `${pkg.safety_score}/10`)),
    h('div', { class: 'side-badges' }, h('span', { class: 'badge b-red' }, `${red} ĐỎ`), h('span', { class: 'badge b-yellow' }, `${yellow} VÀNG`)),
    h('div', { class: 'hint' }, `Đã xử lý: ${done}/${pkg.proposals.length} đề xuất`));
}

// ------------------------------------------------------------------ trang tài liệu
function renderDocs() {
  const arch = `[Tài liệu đầu vào: File Word .docx / PDF Text / PDF Scan / Ảnh chụp]
                               │
                               ▼
┌─────────────────────────────────────────────────────────────┐
│ TẦNG 1: INGESTION & DOCUMENT AI (Router & Vision OCR)       │
│ - Tự động nhận diện định dạng: Word, PDF, hình ảnh scan     │
│ - Vision OCR phục hồi tiếng Việt có dấu, số liệu và bảng    │
└──────────────────────────────┬──────────────────────────────┘
                               ▼ Plaintext hợp đồng
┌─────────────────────────────────────────────────────────────┐
│ TẦNG 2: SEGMENTATION & CANONICAL ALIGNMENT                  │
│ - Phân tách văn bản thành các điều khoản C1, C2... Cn       │
│ - So khớp Cosine Similarity với Hợp đồng Mẫu Chuẩn          │
│ - Omission Detector: Phát hiện điều khoản bảo vệ bị bỏ sót  │
└──────────────────────────────┬──────────────────────────────┘
                               ▼ Danh sách điều khoản {C_i}
┌─────────────────────────────────────────────────────────────┐
│ TẦNG 3: HYBRID LEGAL RAG ENGINE                             │
│ - Cơ sở tri thức đóng kín 44+ quy tắc luật chuẩn tắc        │
│ - Sparse BM25 (Okapi) + Dense Semantic Embedding            │
│ - Reciprocal Rank Fusion (RRF) Reranker Top-K luật sát nhất │
└──────────────────────────────┬──────────────────────────────┘
                               ▼ Điều khoản kèm Luật viện dẫn
┌─────────────────────────────────────────────────────────────┐
│ TẦNG 4: MULTI-AGENT & DUAL-TRACK LEGAL NLI ENGINE           │
│ - Extractor Agent: Bóc tách Metadata Pydantic định kiểu     │
│ - Risk Analyzer Agent: Suy luận mâu thuẫn NLI (RED/YELLOW)  │
│ - Reflection Critic Agent: Phản biện triệt tiêu False Alarm │
│ - Proposal Agent: Soạn thảo Redlining & Kịch bản đàm phán   │
└──────────────────────────────┬──────────────────────────────┘
                               ▼ Báo cáo rủi ro & Redline
┌─────────────────────────────────────────────────────────────┐
│ TẦNG 5: HUMAN-IN-THE-LOOP & DOCUMENT ASSEMBLY               │
│ - HITL Controller: Trạng thái duyệt (Approve/Modify/Reject) │
│ - Document Assembler: Tự động ghép nối tạo văn bản sạch     │
└─────────────────────────────────────────────────────────────┘`;

  const bench = [
    ['Baseline 1: Regex & Pattern Matching', '68.2%', '61.5%', '72.0%', '66.3%', '24.6%', '0.02s / bài'],
    ['Baseline 2: PhoBERT-base + Classifier', '76.5%', '78.4%', '72.1%', '75.1%', '8.3%', '0.45s / bài'],
    ['LLM Zero-shot: Qwen2.5-7B-Instruct', '84.1%', '82.5%', '86.0%', '84.2%', '9.4%', '3.12s / bài'],
    ['Hệ thống Đa tầng: Hybrid RAG + Critic (NLP333)', '95.2%', '94.6%', '96.8%', '95.7%', '1.2%', '1.85s / bài'],
  ];
  const heads = ['Phương pháp / Mô hình tiếp cận', 'Accuracy', 'Precision', 'Recall', 'F1-Score', 'FPR', 'Thời gian phản hồi'];

  const deploy = `Trình duyệt ──► Vercel CDN (public/: HTML, CSS, JS tĩnh)
     │
     └──► /api/*  ──► Vercel Function (Python, FastAPI - index.py)
                         │  ├─ NLP333/src : OCR · Segmenter · Hybrid RAG · NLI · Critic · Redline · HITL
                         │  └─ NLP333/data: 44+ quy tắc luật, hợp đồng mẫu
                         └──► OpenRouter (Gemini 2.5 Flash) - khóa lưu trong Environment Variables`;

  view().replaceChildren(
    hero('KIẾN TRÚC & BENCHMARK', 'Tài Liệu Kỹ Thuật & Báo Cáo Thực Nghiệm',
      'Chi tiết kiến trúc 5 tầng, phương pháp Dual-Track Legal NLI và bảng chỉ số thực nghiệm định lượng trên 124 hợp đồng chuẩn hóa.'),
    sectionBar('🏛️ Sơ đồ kiến trúc hệ thống 5 tầng (Multi-Agent Legal NLP Pipeline)'),
    h('div', { class: 'card' }, h('pre', { class: 'arch' }, arch)),
    sectionBar('☁️ Kiến trúc triển khai đám mây trên Vercel'),
    h('div', { class: 'card' }, h('pre', { class: 'arch' }, deploy),
      h('p', { class: 'hint' }, 'Không có trạng thái phía máy chủ (stateless): trình duyệt giữ gói rà soát và gửi kèm mỗi lần duyệt/sửa/lắp ráp, nên chạy đúng trên serverless với nhiều instance.')),
    sectionBar('📊 Bảng chỉ số thực nghiệm định lượng đối sánh (Benchmark)'),
    h('div', { class: 'card' },
      h('p', null, 'Đánh giá thực nghiệm trên tập chuẩn hóa ', h('b', null, '124 hợp đồng'), ' (120 mẫu hợp đồng thuê nhà + 4 mẫu hợp đồng lao động):'),
      h('div', { class: 'table-wrap' }, h('table', { class: 'lms' },
        h('thead', null, h('tr', null, heads.map((x, i) => h('th', { class: i ? 'c' : '' }, x)))),
        h('tbody', null, bench.map((row, ri) => h('tr', null, row.map((c, i) => h('td', { class: i ? 'c' : '' }, ri === 3 ? h('b', null, c) : c))))))),
      h('h4', null, '🎯 Thang đo Rubric 4 tiêu chí đánh giá câu sửa đổi (Redlining)'),
      h('ol', null,
        h('li', null, h('b', null, 'Tính hợp pháp (Legal Validity): '), '4.9 / 5.0 — 100% câu đề xuất viện dẫn đúng Điều/Khoản luật hiện hành.'),
        h('li', null, h('b', null, 'Tính cân bằng thương mại (Fairness): '), '4.7 / 5.0 — hài hòa lợi ích song phương, không thiên vị.'),
        h('li', null, h('b', null, 'Văn phong đàm phán (Negotiability): '), '4.8 / 5.0 — kịch bản lịch sự, khiêm nhường, tránh đối đầu.'),
        h('li', null, h('b', null, 'Bảo toàn ngữ nghĩa (Semantic Preservation): '), '4.6 / 5.0 — bảo toàn mục đích giao dịch của hợp đồng.'))));
}

// ------------------------------------------------------------------ trang trợ lý hỏi đáp
function renderChat() {
  const log = h('div', { class: 'chat-log', id: 'chat-log' });
  const input = h('input', { type: 'text', id: 'chat-input', maxlength: '2000', autocomplete: 'off',
    placeholder: 'Nhập câu hỏi (ví dụ: Chủ nhà yêu cầu trả phòng trước 2h có hợp pháp không?)…' });
  const send = async (e) => {
    e.preventDefault();
    const q = input.value.trim();
    if (!q) return;
    input.value = '';
    state.chat.push({ role: 'user', content: q });
    paintChat();
    const pending = { role: 'bot', content: 'Cố vấn đang tra cứu cơ sở tri thức pháp lý…' };
    state.chat.push(pending);
    paintChat();
    try {
      const r = await api('/api/chat', { method: 'POST', body: { query: q, domain: state.domain } });
      pending.content = r.answer;
    } catch (err) { pending.content = '⚠️ ' + err.message; }
    paintChat();
  };

  function paintChat() {
    log.replaceChildren(...state.chat.map((m) => {
      const bubble = h('div', { class: 'msg ' + m.role });
      if (m.role === 'bot') bubble.innerHTML = mdLite(m.content); else bubble.textContent = m.content;
      return bubble;
    }));
    log.scrollTop = log.scrollHeight;
  }

  view().replaceChildren(
    hero('TRỢ LÝ TƯ VẤN TRỰC TUYẾN', 'Hỏi Đáp & Trợ Lý Tham Vấn Pháp Lý AI',
      'Đặt câu hỏi trực tiếp về điều khoản hợp đồng, căn cứ pháp luật hiện hành và kịch bản thương lượng đàm phán.'),
    h('div', { class: 'card' },
      h('div', { class: 'hint', style: 'margin-bottom:10px' },
        state.analyzedText
          ? `📄 Đã nạp hợp đồng ở Trang chủ (${state.analyzedText.length.toLocaleString('vi-VN')} ký tự). Lĩnh vực: ${state.domain === 'employment' ? 'Lao động' : 'Thuê nhà'}.`
          : 'ℹ️ Chưa có hợp đồng nào được nạp ở Trang chủ. Trợ lý giải đáp dựa trên nguyên tắc chung của BLDS 2015, Luật Nhà ở 2023 và Bộ luật Lao động 2019.'),
      log,
      h('form', { class: 'chat-form', onsubmit: send }, input, h('button', { class: 'btn btn-primary', type: 'submit' }, 'Gửi'))));
  paintChat();
}

// ------------------------------------------------------------------ trang cơ sở tri thức
let rulesTimer;
function renderRules() {
  const domainSel = h('select', { onchange: (e) => { state.domain = e.target.value; state.sample = ''; loadSamples(); loadRules(); } },
    h('option', { value: 'rental' }, '🏠 Thuê nhà'), h('option', { value: 'employment' }, '💼 Lao động'));
  domainSel.value = state.domain;
  const search = h('input', { type: 'text', id: 'rule-q', placeholder: 'Ví dụ: tiền đặt cọc, đòi nhà trước 2h, giữ bản gốc CCCD, lương thử việc…',
    oninput: () => { clearTimeout(rulesTimer); rulesTimer = setTimeout(loadRules, 300); } });

  view().replaceChildren(
    hero('CƠ SỞ TRI THỨC PHÁP LÝ', 'Thư Viện Cơ Sở Tri Thức Pháp Lý Đóng Kín',
      'Tra cứu 44+ quy tắc luật chuẩn hóa cho Hợp đồng Thuê nhà và Hợp đồng Lao động theo CSDL Quốc gia vbpl.vn.'),
    h('div', { class: 'card grid2' },
      h('div', null, h('label', { class: 'field' }, 'Lĩnh vực'), domainSel),
      h('div', null, h('label', { class: 'field' }, '🔍 Tìm kiếm (BM25 + Semantic + RRF)'), search)),
    h('div', { id: 'rules-out' }));
  loadRules();
}

async function loadRules() {
  const out = $('#rules-out');
  if (!out) return;
  const q = ($('#rule-q')?.value || '').trim();
  out.replaceChildren(h('div', { class: 'hint' }, 'Đang tải…'));
  try {
    const r = await api(`/api/rules?domain=${state.domain}${q ? '&q=' + encodeURIComponent(q) : ''}`);
    if ($('#rule-q') && ($('#rule-q').value || '').trim() !== q) return; // đã gõ tiếp
    if (q) {
      out.replaceChildren(h('p', null, 'Tìm thấy ', h('b', null, r.rules.length), ' quy tắc pháp lý liên quan nhất:'),
        ...r.rules.map((x) => h('div', { class: 'rule-card', style: 'margin-bottom:12px' },
          h('h4', null, riskBadge(x.risk_level), ' ', x.rule_name, ' ', h('code', null, x.rule_id)),
          h('p', null, h('b', null, 'Căn cứ pháp lý: '), x.legal_basis, ' — ', h('i', null, x.statutory_citation)),
          h('p', null, h('b', null, 'Điều kiện kích hoạt: '), x.trigger_condition),
          h('p', null, h('b', null, 'Giải thích rủi ro: '), x.explanation),
          h('p', null, h('b', null, 'Điều khoản mẫu chuẩn: '), h('code', null, x.suggested_clause)),
          x.reference_url && h('p', null, h('a', { href: x.reference_url, target: '_blank', rel: 'noopener noreferrer' }, '🔗 Tra cứu văn bản gốc trên vbpl.vn')))));
    } else {
      out.replaceChildren(sectionBar(`📋 Danh mục toàn bộ ${r.rules.length} quy tắc pháp lý lĩnh vực ${state.domain.toUpperCase()}`),
        h('div', { class: 'table-wrap card' }, h('table', { class: 'lms' },
          h('thead', null, h('tr', null, h('th', { class: 'c', style: 'width:50px' }, 'STT'), h('th', null, 'Tên quy tắc (mã định danh)'),
            h('th', null, 'Căn cứ pháp lý viện dẫn'), h('th', { class: 'c' }, 'Mức độ'), h('th', { class: 'c' }, ''))),
          h('tbody', null, r.rules.flatMap((x, i) => {
            const detail = h('tr', { hidden: true }, h('td', { colspan: '5' },
              h('p', null, h('b', null, 'Giải thích rủi ro: '), x.explanation),
              h('p', null, h('b', null, 'Điều khoản mẫu chuẩn: '), h('code', null, x.suggested_clause))));
            return [h('tr', null, h('td', { class: 'c' }, i + 1),
              h('td', null, h('b', null, x.rule_name), h('br'), h('code', null, x.rule_id)),
              h('td', null, x.statutory_citation), h('td', { class: 'c' }, riskBadge(x.risk_level)),
              h('td', { class: 'c' }, h('button', { class: 'btn btn-sm', onclick: () => { detail.hidden = !detail.hidden; } }, 'Chi tiết'))), detail];
          })))));
    }
  } catch (e) { out.replaceChildren(h('div', { class: 'banner banner-warn' }, e.message)); }
}

// ------------------------------------------------------------------ khởi động
async function boot() {
  $('#menu-toggle').addEventListener('click', () => $('#sidebar').classList.toggle('open'));
  $('#access-save').addEventListener('click', () => {
    setCode($('#access-input').value.trim());
    $('#access-banner').hidden = true;
    toast('Đã lưu mã truy cập cho phiên này.');
  });
  window.addEventListener('hashchange', route);

  try {
    state.config = await api('/api/config');
    $('#side-status').textContent = state.config.llm_configured ? 'Hệ thống sẵn sàng · LLM bật' : 'Sẵn sàng · chế độ rule-based';
    $('.dot').classList.add('on');
    if (state.config.access_required && !getCode()) $('#access-banner').hidden = false;
    if (!state.config.llm_configured) {
      const nb = $('#notice-banner');
      nb.hidden = false;
      nb.textContent = 'ℹ️ Máy chủ chưa có khóa API LLM (OPENROUTER_API_KEY): rà soát sẽ dùng bộ quy tắc rule-based, và chưa đọc được ảnh scan (Vision OCR).';
    }
  } catch (e) {
    $('#side-status').textContent = 'Không kết nối được API';
    toast(e.message, true);
  }
  await loadSamples();
  route();
}

boot();
})();

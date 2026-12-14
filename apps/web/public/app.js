// Minimal admin UI. Everything is read from and written to the HTTP API; this file holds no business rules.
// All governance changes go through change sets: the UI only drafts items, evaluates, approves and authorizes.
// Rendering uses textContent only (no innerHTML) so stored text can never become markup.

const state = { token: sessionStorage.getItem('gov.token') ?? '', me: null, view: 'overview', param: null };

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat(Infinity)) {
    if (c === undefined || c === null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}
const tag = (text, kind = '') => h('span', { class: `tag ${kind}` }, text);
const pre = (value) => h('pre', {}, typeof value === 'string' ? value : JSON.stringify(value, null, 2));
const scopeKey = (r) => `${r.provider}:${r.namespace}:${r.externalId}`;
const btn = (label, onclick, cls = '') => h('button', { class: `act ${cls}`, onclick }, label);

function toast(message, bad = false) {
  const el = h('div', { class: bad ? 'bad' : '' }, message);
  document.getElementById('toast').append(el);
  setTimeout(() => el.remove(), bad ? 9000 : 3500);
}

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: { authorization: `Bearer ${state.token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = json.details ? `\n${JSON.stringify(json.details, null, 2)}` : '';
    throw new Error(`${res.status} ${json.error ?? ''}: ${json.message ?? ''}${detail}`);
  }
  return json;
}
async function act(fn, ok) {
  try { const r = await fn(); if (ok) toast(ok); await render(); return r; } catch (e) { toast(e.message, true); }
}

// ── Views ────────────────────────────────────────────────────────────────────────────────────────────────
const VIEWS = {
  overview: { label: 'スコープ / マトリクス', render: viewOverview },
  definitions: { label: '定義', render: viewDefinitions },
  policies: { label: 'ポリシー / バインディング', render: viewPolicies },
  effective: { label: '実効ポリシー', render: viewEffective },
  changes: { label: 'ChangeSet', render: viewChanges },
  history: { label: '履歴', render: viewHistory },
};

function effectSummary(e) {
  const parts = [];
  if (e.denied) parts.push(tag('denied', 'bad'));
  for (const c of e.conflicts) parts.push(tag(c, 'bad'));
  parts.push(tag(e.changeAuthority, e.changeAuthority === 'autonomous' ? 'ok' : e.changeAuthority === 'prohibited' ? 'bad' : 'warn'));
  for (const a of e.approvals) parts.push(tag(`approve:${a.role}${a.humanOnly ? '(human)' : ''}`));
  for (const c of e.checks) parts.push(tag(`check:${c}`));
  if (e.representations) parts.push(tag(`repr:${e.representations.join('|')}`));
  if (e.canonical) parts.push(tag(`canonical:${e.canonical}`));
  if (e.existence) parts.push(tag(e.existence));
  if (e.retention) parts.push(tag(e.retention));
  return parts;
}

async function viewOverview() {
  const [{ scopes, revision }, matrix] = await Promise.all([api('GET', '/api/scopes'), api('GET', '/api/matrix')]);
  const children = new Map();
  for (const s of scopes) {
    const p = s.parent ? scopeKey(s.parent) : '';
    children.set(p, [...(children.get(p) ?? []), s]);
  }
  const tree = (parent) => {
    const list = children.get(parent) ?? [];
    if (!list.length) return null;
    return h('ul', {}, list.map((s) => h('li', {}, h('code', {}, scopeKey(s.ref)), ' ', h('span', { class: 'muted' }, s.label), tree(scopeKey(s.ref)))));
  };
  const cell = new Map(matrix.cells.map((c) => [`${c.scope}|${c.definitionType}`, c.effective]));
  return [
    h('h2', {}, `スコープ (governance revision ${revision})`),
    h('div', { class: 'card tree' }, tree('')),
    h('h2', {}, 'スコープ × 定義タイプ（update / impact unknown の実効ポリシー）'),
    h('div', { class: 'scroll' }, h('table', { class: 'matrix' },
      h('tr', {}, h('th', {}, 'scope'), matrix.definitionTypes.map((t) => h('th', {}, t))),
      matrix.scopes.map((s) => h('tr', {}, h('td', {}, h('code', {}, scopeKey(s.ref))),
        matrix.definitionTypes.map((t) => h('td', {}, effectSummary(cell.get(`${scopeKey(s.ref)}|${t}`)))))))),
  ];
}

async function viewDefinitions() {
  const [types, { definitions, revision }] = await Promise.all([api('GET', '/api/definition-types'), api('GET', '/api/definitions')]);
  const schemaBox = h('div');
  const showSchema = async (id) => { schemaBox.replaceChildren(h('h2', {}, `schema: ${id}`), pre(await api('GET', `/api/definition-types/${encodeURIComponent(id)}/schema`))); };
  const historyBox = h('div');
  const showHistory = async (id) => { historyBox.replaceChildren(h('h2', {}, `履歴: ${id}`), pre(await api('GET', `/api/definitions/${encodeURIComponent(id)}/history`))); };
  return [
    h('h2', {}, '定義タイプ'),
    h('table', {}, h('tr', {}, ['id', 'subject', 'semantics', 'representation', 'schema', 'description'].map((x) => h('th', {}, x))),
      types.map((t) => h('tr', {}, h('td', {}, h('code', {}, t.id)), h('td', {}, t.subject), h('td', {}, t.semantics), h('td', {}, t.representation),
        h('td', {}, t.schema ? h('a', { href: '#', onclick: (e) => { e.preventDefault(); showSchema(t.id).catch((x) => toast(x.message, true)); } }, `${t.schema.id}@${t.schema.version}`) : '—'),
        h('td', {}, t.description)))),
    schemaBox,
    h('h2', {}, `現行の型付き定義 (revision ${revision}) — 履歴は別表示`),
    h('table', {}, h('tr', {}, ['id', 'type', 'scope', 'key', 'retention', 'rev', 'payload'].map((x) => h('th', {}, x))),
      definitions.map((d) => h('tr', {}, h('td', {}, h('a', { href: '#', onclick: (e) => { e.preventDefault(); showHistory(d.id).catch((x) => toast(x.message, true)); } }, d.id)),
        h('td', {}, d.type), h('td', {}, h('code', {}, scopeKey(d.scope))), h('td', {}, d.key), h('td', {}, d.retention), h('td', { class: 'num' }, d.revision), h('td', {}, pre(d.payload))))),
    historyBox,
  ];
}

async function viewPolicies() {
  const [policies, bindings, standard] = await Promise.all([api('GET', '/api/policies'), api('GET', '/api/bindings'), api('GET', '/api/standard-policies')]);
  const active = new Set(policies.map((p) => p.id));
  const draft = (items, title) => act(async () => {
    const cs = await api('POST', '/api/change-sets', { title, items });
    state.view = 'changes'; state.param = cs.id;
  }, 'ChangeSet を作成しました（評価・承認が必要です）');
  return [
    h('h2', {}, '有効なポリシー'),
    h('table', {}, h('tr', {}, ['id', 'rev', 'title', 'rules', ''].map((x) => h('th', {}, x))),
      policies.map((p) => h('tr', {}, h('td', {}, h('code', {}, p.id)), h('td', { class: 'num' }, p.revision), h('td', {}, p.title), h('td', {}, pre(p.rules)),
        h('td', {}, btn('廃止を提案', () => draft([{ op: 'policy.retire', id: p.id, expectedRevision: p.revision }], `Retire policy ${p.id}`), 'danger'))))),
    h('h2', {}, 'バインディング'),
    h('table', {}, h('tr', {}, ['id', 'policy', 'scope', 'descendants', 'rev', ''].map((x) => h('th', {}, x))),
      bindings.map((b) => h('tr', {}, h('td', {}, h('code', {}, b.id)), h('td', {}, b.policyId), h('td', {}, h('code', {}, scopeKey(b.target))), h('td', {}, String(b.includeDescendants)), h('td', { class: 'num' }, b.revision),
        h('td', {}, btn('削除を提案', () => draft([{ op: 'binding.remove', id: b.id, expectedRevision: b.revision }], `Remove binding ${b.id}`), 'danger'))))),
    h('h2', {}, '標準ポリシー（プロジェクトごとに承認を経て有効化）'),
    h('table', {}, h('tr', {}, ['id', 'title', '', ''].map((x) => h('th', {}, x))),
      standard.map((p) => h('tr', {}, h('td', {}, h('code', {}, p.id)), h('td', {}, p.title), h('td', {}, active.has(p.id) ? tag('active', 'ok') : ''),
        h('td', {}, active.has(p.id) ? '' : btn('有効化を提案', () => draft([
          { op: 'policy.put', policy: { id: p.id, title: p.title, ...(p.rationale ? { rationale: p.rationale } : {}), rules: p.rules }, expectedRevision: null },
          { op: 'binding.put', binding: { id: `root-${p.id}`, policyId: p.id, target: { provider: 'gov', namespace: 'workspace', externalId: 'root' }, includeDescendants: true }, expectedRevision: null },
        ], `Activate standard policy ${p.id}`), 'secondary'))))),
  ];
}

async function viewEffective() {
  const { scopes } = await api('GET', '/api/scopes');
  const types = await api('GET', '/api/definition-types');
  const out = h('div');
  const sel = (name, values, first) => h('select', { name }, first ? h('option', { value: '' }, first) : null, values.map((v) => h('option', { value: v }, v)));
  const form = h('form', { class: 'row', onsubmit: async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    const [provider, namespace, ...rest] = String(f.get('scope')).split(':');
    const q = { scope: { provider, namespace, externalId: rest.join(':') }, target: f.get('target'), operation: f.get('operation'), impact: f.get('impact'), ...(f.get('definitionType') ? { definitionType: f.get('definitionType') } : {}) };
    try { const r = await api('POST', '/api/effective-policy', q); out.replaceChildren(h('div', { class: 'card' }, effectSummary(r.effective)), pre(r.effective)); } catch (x) { toast(x.message, true); }
  } },
    sel('scope', scopes.map((s) => scopeKey(s.ref))),
    sel('target', ['definition', 'model', 'implementation', 'test', 'policy', 'binding', 'scope', 'definition_type', 'schema']),
    sel('operation', ['update', 'create', 'delete', 'rename', 'move', 'split', 'merge']),
    sel('impact', ['unknown', 'breaking', 'compatible', 'equivalent', 'editorial']),
    sel('definitionType', types.map((t) => t.id), '(definition type)'),
    h('button', { class: 'act', type: 'submit' }, '解決'));
  return [h('h2', {}, '実効ポリシーの照会（保存はしません。常に現行の正本から計算）'), form, out];
}

const TEMPLATE = {
  title: 'Describe the change',
  items: [{ op: 'definition.put', expectedRevision: null, definition: { id: 'latency-checkout', type: 'application.latency', key: 'checkout', scope: { provider: 'gov', namespace: 'workspace', externalId: 'root' }, schemaVersion: 1, retention: 'persistent', payload: { target: 'checkout', percentile: 99, maximumMs: 300 } } }],
};

async function viewChanges() {
  if (state.param) return viewChangeSet(state.param);
  const list = await api('GET', '/api/change-sets');
  const editor = h('textarea', { spellcheck: 'false' }, JSON.stringify(TEMPLATE, null, 2));
  return [
    h('h2', {}, 'ChangeSet 一覧'),
    h('table', {}, h('tr', {}, ['id', 'title', 'state', 'proposer', 'updated'].map((x) => h('th', {}, x))),
      list.map((c) => h('tr', {}, h('td', {}, h('a', { href: '#', onclick: (e) => { e.preventDefault(); state.param = c.id; render(); } }, c.id)),
        h('td', {}, c.title), h('td', {}, tag(c.state, c.state === 'Committed' ? 'ok' : ['Rejected', 'RecoveryRequired', 'PublicationIncomplete'].includes(c.state) ? 'bad' : c.state === 'Integrating' ? 'warn' : '')), h('td', {}, c.proposer), h('td', {}, c.updatedAt)))),
    h('h2', {}, '新しい ChangeSet（ProposeChangeRequest JSON）'),
    editor,
    h('div', { class: 'row' }, btn('提案', () => act(async () => {
      const cs = await api('POST', '/api/change-sets', JSON.parse(editor.value));
      state.param = cs.id;
    }, '提案しました'))),
  ];
}

function evidenceTable(list, on) {
  if (!list.length) return h('div', { class: 'muted' }, 'まだありません。');
  return h('table', {}, h('tr', {}, ['check', 'result', 'verifier', 'on', 'at', 'detail'].map((x) => h('th', {}, x))),
    list.map((e) => h('tr', {}, h('td', {}, e.check), h('td', {}, e.passed ? tag('passed', 'ok') : tag('failed', 'bad')), h('td', {}, e.verifier), h('td', {}, h('code', {}, on(e))), h('td', {}, e.at), h('td', {}, e.detail))));
}

async function viewChangeSet(id) {
  const [cs, completion] = await Promise.all([api('GET', `/api/change-sets/${encodeURIComponent(id)}`), api('GET', `/api/change-sets/${encodeURIComponent(id)}/completion`)]);
  const ev = cs.evaluation;
  const myRoles = state.me?.roles ?? [];
  const path = (s) => `/api/change-sets/${encodeURIComponent(id)}/${s}`;
  const actions = h('div', { class: 'row' },
    btn('← 一覧', () => { state.param = null; render(); }, 'secondary'),
    btn('評価', () => act(() => api('POST', path('evaluate')), '評価しました')),
    ev && ['administrator', 'domain_owner', 'reviewer'].filter((r) => myRoles.includes(r)).map((role) =>
      btn(`承認 (${role})`, () => act(() => api('POST', path('approvals'), { fingerprint: ev.fingerprint, role }), '承認しました'), 'secondary')),
    cs.state === 'Evaluated' && cs.approvals.some((a) => a.approver === state.me?.id) ? btn('自分の承認を取り消す', () => act(() => api('POST', path('approvals/withdraw')), '承認を取り消しました'), 'danger') : null,
    btn('認可', () => act(() => api('POST', path('authorize')), '認可しました')),
    ev && ev.targets.length > 0 ? btn('反映開始', () => act(() => api('POST', path('publication/start')), '反映を開始しました'), 'secondary') : null,
    ev && ev.targets.length > 0 ? btn('反映を観測', () => act(() => api('POST', path('publication/observe')), '観測しました'), 'secondary') : null,
    ['Publishing', 'PublicationIncomplete', 'Integrating'].includes(cs.state) && myRoles.includes('administrator') ? btn('回復へ移行', () => { const reason = prompt('理由（反映を証明できない事情）'); if (reason) act(() => api('POST', path('recovery/require'), { reason }), '回復待ちにしました'); }, 'danger') : null,
    cs.state === 'RecoveryRequired' && myRoles.includes('administrator') ? btn('回復を確定', () => act(() => api('POST', path('recover')), '確定しました'), 'secondary') : null,
    cs.state === 'RecoveryRequired' && myRoles.includes('administrator') ? btn('反映を放棄', () => { const reason = prompt('放棄の理由'); if (reason) act(() => api('POST', path('abandon'), { reason }), '放棄しました'); }, 'danger') : null,
    btn('却下', () => { const reason = prompt('却下理由'); if (reason) act(() => api('POST', path('reject'), { reason }), '却下しました'); }, 'danger'),
    btn('取消', () => act(() => api('POST', path('cancel')), '取り消しました'), 'danger'));
  const history = await api('GET', `/api/history?changeSet=${encodeURIComponent(id)}`);
  // Every verification run, also those a later run replaced: a check that only passed on a rerun stays visible.
  const runs = history.filter((e) => e.action === 'evidence' || e.action === 'integration-evidence');
  const failedRuns = runs.filter((e) => !e.detail.passed);
  const failedChecks = [...new Set(failedRuns.map((e) => e.detail.check))].map((c) => `${c} (${failedRuns.filter((e) => e.detail.check === c).length} 回)`);
  return [
    h('h2', {}, `${cs.title} `, tag(cs.state)),
    h('div', { class: 'muted' }, `${cs.id} · proposer ${cs.proposer} · version ${cs.version} · ${cs.updatedAt}`),
    cs.note ? h('div', { class: 'card' }, cs.note) : null,
    actions,
    h('div', { class: 'card' }, h('strong', {}, '完了判定: '), completion.canAuthorize ? tag('authorizable', 'ok') : tag('not authorizable', 'warn'), completion.stale ? tag('stale', 'bad') : null, ' ', completion.next),
    ev ? [
      h('h2', {}, `評価 fingerprint ${ev.fingerprint.slice(0, 16)}… (governance revision ${ev.governanceRevision})`),
      ev.blockers.length ? h('div', { class: 'card' }, h('strong', {}, 'ブロッカー'), h('ul', {}, ev.blockers.map((b) => h('li', {}, b)))) : null,
      ev.relaxations.length ? h('div', { class: 'card' }, h('strong', {}, '緩和の検出（独立した人間の管理者承認が必要）'), pre(ev.relaxations)) : null,
      h('h2', {}, '義務'),
      h('table', {}, h('tr', {}, ['obligation', 'satisfied', 'reasons'].map((x) => h('th', {}, x))),
        cs.evaluation.obligations.map((o) => h('tr', {}, h('td', {}, h('code', {}, o.id)), h('td', {}, o.satisfied ? tag('yes', 'ok') : tag('no', 'warn')), h('td', {}, o.reasons.join('; '))))),
      h('h2', {}, '影響（変更ごとの実効ポリシー）'),
      h('table', {}, h('tr', {}, ['target', 'ref', 'operation', 'impact', 'scope', 'source', 'effective'].map((x) => h('th', {}, x))),
        ev.changes.map(({ change: c, effective }) => h('tr', {}, h('td', {}, c.target), h('td', {}, h('code', {}, c.ref)), h('td', {}, c.operation), h('td', {}, c.impact), h('td', {}, h('code', {}, scopeKey(c.scope))), h('td', {}, c.source), h('td', {}, effectSummary(effective))))),
    ] : h('div', { class: 'card muted' }, '未評価です。'),
    h('h2', {}, '承認'),
    pre(cs.approvals),
    h('h2', {}, '証跡（検証項目ごとの最新の結果）'),
    evidenceTable(cs.evidence, (e) => e.fingerprint.slice(0, 12)),
    runs.length ? [
      h('h2', {}, '検証の実行履歴'),
      failedChecks.length ? h('div', { class: 'card' }, h('strong', {}, '失敗した実行があります: '), failedChecks.join(', '), h('div', { class: 'muted' }, '後の再実行で合格していても、不安定なテストや一時的な破損の可能性があります。')) : null,
      h('table', {}, h('tr', {}, ['at', 'verifier', 'check', 'on', 'result'].map((x) => h('th', {}, x))),
        runs.map((e) => h('tr', {}, h('td', {}, e.at), h('td', {}, e.actor), h('td', {}, e.detail.check),
          h('td', {}, e.action === 'integration-evidence' ? ['merge ', h('code', {}, String(e.detail.revision).slice(0, 12))] : ['candidate ', h('code', {}, String(e.detail.fingerprint).slice(0, 12))]),
          h('td', {}, e.detail.passed ? tag('passed', 'ok') : tag('failed', 'bad'))))),
    ] : null,
    cs.observations.length ? [h('h2', {}, '反映の観測'), h('table', {}, h('tr', {}, ['target', 'head', 'proof', 'merge result'].map((x) => h('th', {}, x))),
      cs.observations.map((o) => h('tr', {}, h('td', {}, o.target), h('td', {}, h('code', {}, o.head ?? '—')), h('td', {}, o.via ? tag(o.via, 'ok') : tag('not proven', 'warn')),
        h('td', {}, o.combined ? [h('code', {}, o.combined.slice(0, 12)), ' ', tag('要検証', 'warn')] : '—'))))] : null,
    completion.integration.length ? [
      h('h2', {}, '統合検証（基準が動いた後のマージ結果）'),
      h('div', { class: 'muted' }, 'マージ結果は誰も検証していないため、検証義務をマージ結果でも満たすまで確定しません。失敗した場合は main を新しい ChangeSet で直すか、人間の管理者が回復へ移行します。'),
      h('table', {}, h('tr', {}, ['target', 'merge result', 'unmet checks'].map((x) => h('th', {}, x))),
        completion.integration.map((i) => h('tr', {}, h('td', {}, i.target), h('td', {}, h('code', {}, i.revision)), h('td', {}, i.unmet.length ? i.unmet.join(', ') : tag('all passed', 'ok'))))),
      evidenceTable(cs.integrationEvidence, (e) => e.revision.slice(0, 12)),
    ] : null,
    h('h2', {}, '項目'),
    pre({ items: cs.items, external: cs.external }),
    h('h2', {}, '履歴'),
    pre(history),
  ];
}

async function viewHistory() {
  const history = await api('GET', '/api/history?limit=200');
  return [h('h2', {}, '監査履歴（新しい順）'),
    h('table', {}, h('tr', {}, ['seq', 'at', 'actor', 'action', 'change set', 'rev', 'detail'].map((x) => h('th', {}, x))),
      history.map((e) => h('tr', {}, h('td', { class: 'num' }, e.seq), h('td', {}, e.at), h('td', {}, e.actor), h('td', {}, e.action), h('td', {}, e.changeSetId ?? ''), h('td', { class: 'num' }, e.governanceRevision), h('td', {}, pre(e.detail)))))];
}

// ── Shell ────────────────────────────────────────────────────────────────────────────────────────────────
function login() {
  const input = h('input', { type: 'password', placeholder: 'gov_… token', size: 48 });
  const main = document.getElementById('main');
  main.replaceChildren(h('div', { class: 'card' }, h('p', {}, '管理 CLI で発行したトークンでサインインします（ブラウザのセッション中のみ保持）。'),
    h('form', { class: 'row', onsubmit: (e) => { e.preventDefault(); state.token = input.value.trim(); sessionStorage.setItem('gov.token', state.token); start(); } }, input, h('button', { class: 'act', type: 'submit' }, 'サインイン'))));
}

async function render() {
  const nav = document.getElementById('nav');
  nav.replaceChildren(...Object.entries(VIEWS).map(([k, v]) => h('button', { class: state.view === k ? 'active' : '', onclick: () => { state.view = k; state.param = null; render(); } }, v.label)));
  const main = document.getElementById('main');
  try {
    main.replaceChildren(...[await VIEWS[state.view].render()].flat(Infinity).filter(Boolean));
  } catch (e) {
    main.replaceChildren(h('div', { class: 'card' }, e.message));
  }
}

async function start() {
  if (!state.token) return login();
  try {
    state.me = await api('GET', '/api/me');
  } catch (e) {
    sessionStorage.removeItem('gov.token'); state.token = '';
    toast(e.message, true);
    return login();
  }
  document.getElementById('who').replaceChildren(`${state.me.id} (${state.me.kind}: ${state.me.roles.join(', ')}) `,
    h('a', { href: '#', onclick: (e) => { e.preventDefault(); sessionStorage.removeItem('gov.token'); location.reload(); } }, 'sign out'));
  await render();
}

start();

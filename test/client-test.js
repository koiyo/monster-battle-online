// クライアントテスト：public/index.html のスクリプトを軽量DOMスタブ上で実行し、
// 実際のサーバーと WebSocket 接続して画面遷移・表示を検証する。
// 実行: npm run test:client
// 検証内容:
// - 改修1: ルーム作成直後に待機画面（大きなルームコード）が出て、相手参加で閉じる
// - 改修2: オンラインでは相手名の横に「CPU」が出ない（「相手」）、CPU対戦では「CPU」が出る
// - 改修3: 編集画面のデッキ検証（30枚・同名3枚）と保存、オンラインへのカスタム持ち込み、
//          不正な保存データでのフォールバック通知
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { spawn } = require('child_process');
const RealWebSocket = require('ws');

let failures = 0;
let passes = 0;
function check(label, cond, extra = '') {
  console.log(`${cond ? '✅' : '❌'} ${label}${extra ? ' — ' + extra : ''}`);
  if (cond) passes++; else failures++;
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function until(fn, timeout = 8000, label = '条件') {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try { if (fn()) return true; } catch (e) { /* 継続 */ }
    await sleep(60);
  }
  throw new Error(`timeout: ${label}`);
}

/* ================= 軽量DOMスタブ ================= */
const PARENT = { scrollTop: 0, scrollHeight: 0 };
function camel(s) { return s.replace(/-([a-z])/g, (_, c) => c.toUpperCase()); }
function parseAttrs(attrStr) {
  const attrs = {};
  const re = /([\w-]+)(?:="([^"]*)")?/g;
  let m;
  while ((m = re.exec(attrStr))) attrs[m[1]] = m[2] === undefined ? '' : m[2];
  return attrs;
}
class El {
  constructor(tag, doc) {
    this.tagName = (tag || 'div').toUpperCase();
    this._doc = doc || null;
    this.id = '';
    this._classes = new Set();
    this.style = {};
    this.dataset = {};
    this.children = [];
    this.value = '';
    this.checked = false;
    this.disabled = false;
    this._text = '';
    this._html = '';
    this.onclick = null;
    this._listeners = {};
    this.scrollTop = 0;
    this.scrollHeight = 0;
    this.parentElement = PARENT;
  }
  get classList() {
    const s = this._classes;
    return {
      add: (...cs) => cs.forEach(c => s.add(c)),
      remove: (...cs) => cs.forEach(c => s.delete(c)),
      toggle: (c, force) => { const on = force === undefined ? !s.has(c) : !!force; if (on) s.add(c); else s.delete(c); return on; },
      contains: (c) => s.has(c),
    };
  }
  set textContent(v) { this._text = String(v); }
  get textContent() { return this._text; }
  set innerHTML(v) { this._html = String(v); this.children = parseChildren(this._html, this._doc); }
  get innerHTML() { return this._html; }
  addEventListener(type, fn) { (this._listeners[type] = this._listeners[type] || []).push(fn); }
  removeEventListener() {}
  click() { if (this.onclick) this.onclick({ target: this }); }
  closest() { return null; }
}
function parseChildren(htmlStr, doc) {
  const out = [];
  const re = /<(\/?)(\w+)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  let m;
  const selectStack = [];
  while ((m = re.exec(htmlStr))) {
    const closing = m[1] === '/';
    const tag = m[2].toLowerCase();
    if (closing) { if (tag === 'select') selectStack.pop(); continue; }
    const attrs = parseAttrs(m[3] || '');
    if (tag === 'option') {
      const sel = selectStack[selectStack.length - 1];
      if (sel) {
        if (!sel._optSeen) { sel._optSeen = true; sel.value = attrs.value || ''; }
        if ('selected' in attrs) sel.value = attrs.value || '';
      }
      continue;
    }
    const el = new El(tag, doc);
    if (attrs.id) { el.id = attrs.id; if (doc) doc.register(el); }
    if (attrs.class) attrs.class.split(/\s+/).forEach(c => c && el._classes.add(c));
    for (const k of Object.keys(attrs)) if (k.startsWith('data-')) el.dataset[camel(k.slice(5))] = attrs[k];
    if ('value' in attrs) el.value = attrs.value;
    if ('checked' in attrs) el.checked = true;
    out.push(el);
    if (tag === 'select') selectStack.push(el);
  }
  return out;
}
class Doc {
  constructor() { this.byIdMap = new Map(); }
  register(el) { if (el.id) this.byIdMap.set(el.id, el); }
  getElementById(id) {
    let el = this.byIdMap.get(id);
    if (!el) { el = new El('div', this); el.id = id; this.byIdMap.set(id, el); }
    return el;
  }
  querySelectorAll(sel) {
    const parts = sel.trim().split(/\s+/);
    if (parts.length === 2 && parts[0].startsWith('#')) {
      const container = this.byIdMap.get(parts[0].slice(1));
      if (!container) return [];
      const want = parts[1];
      return container.children.filter(ch => want.startsWith('.')
        ? ch._classes.has(want.slice(1))
        : ch.tagName === want.toUpperCase());
    }
    return [];
  }
  createElement(tag) { return new El(tag, this); }
}

const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const engineText = fs.readFileSync(path.join(__dirname, '..', 'game.js'), 'utf8');
const nazoText = fs.readFileSync(path.join(__dirname, '..', 'public', 'nazoments-cards.js'), 'utf8');
const scriptText = engineText + '\n;\n' + nazoText + '\n;\n' +
  [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).join('\n;\n');

function seedStatic(doc) {
  // 静的HTMLの id 付き要素を、初期クラス・値つきで登録する
  const re = /<(\w+)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  let m;
  while ((m = re.exec(html))) {
    const attrs = parseAttrs(m[2] || '');
    if (!attrs.id) continue;
    if (doc.byIdMap.has(attrs.id)) continue;
    const el = new El(m[1], doc);
    el.id = attrs.id;
    if (attrs.class) attrs.class.split(/\s+/).forEach(c => c && el._classes.add(c));
    if ('value' in attrs) el.value = attrs.value;
    doc.register(el);
  }
}
function makeLocalStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  };
}
class WSShim {
  constructor(url) {
    this.readyState = 0;
    this._ws = new RealWebSocket(url);
    this._ws.on('open', () => { this.readyState = 1; if (this.onopen) this.onopen(); });
    this._ws.on('message', (d) => { if (this.onmessage) this.onmessage({ data: d.toString() }); });
    this._ws.on('close', () => { this.readyState = 3; if (this.onclose) this.onclose(); });
    this._ws.on('error', () => { if (this.onerror) this.onerror(new Error('ws error')); });
  }
  send(s) { this._ws.send(s); }
  close() { try { this._ws.close(); } catch (e) {} }
}
function loadPage(port, storage) {
  const doc = new Doc();
  seedStatic(doc);
  const sandbox = {
    document: doc,
    localStorage: storage || makeLocalStorage(),
    WebSocket: WSShim,
    navigator: {},
    location: { protocol: 'http:', host: `localhost:${port}` },
    console, setTimeout, clearTimeout, URL, Blob,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(scriptText, sandbox, { filename: 'index.html.scripts.js' });
  return { sandbox, doc, T: sandbox.__MBTEST__ };
}

/* ================= テスト本体 ================= */
const PORT = 3469;
(async () => {
  const server = spawn('node', ['server.js'], { env: { ...process.env, PORT }, stdio: 'pipe', cwd: path.join(__dirname, '..') });
  try {
    await sleep(900);

    // --- 改修1・2：待機画面と相手タグ（オンライン） ---
    const A = loadPage(PORT);
    A.doc.getElementById('btn-mode-online').click();
    A.doc.getElementById('oname').value = 'そら';
    A.doc.getElementById('btn-create-room').click();
    await until(() => !A.doc.getElementById('overlay-wait').classList.contains('hidden'), 8000, '待機画面の表示');
    const code = A.doc.getElementById('wait-code').textContent;
    check('改修1：ルーム作成直後に待機画面が出て、大きなルームコードが表示される',
      /^[A-Z0-9]{4}$/.test(code), `code=${code}`);
    check('改修1：待機中は対戦画面の上に待機画面が重なっている（対戦画面も表示状態）',
      !A.doc.getElementById('screen-game').classList.contains('hidden'));

    const B = loadPage(PORT);
    B.doc.getElementById('oname').value = 'ほし';
    B.doc.getElementById('ocode').value = code;
    B.doc.getElementById('btn-join-room').click();
    await until(() => B.T.cur && B.T.cur.phase === 'playing', 8000, 'ゲスト側の対戦開始');
    await until(() => A.doc.getElementById('overlay-wait').classList.contains('hidden'), 8000, '待機画面が閉じる');
    check('改修1：相手が参加するとホストの待機画面が閉じて対戦が始まる', A.T.cur && A.T.cur.phase === 'playing');
    check('改修2：オンラインでは相手の名前が正しく表示される', A.doc.getElementById('foe-name').textContent === 'ほし',
      A.doc.getElementById('foe-name').textContent);
    check('改修2：オンラインでは相手タグが「相手」で「CPU」と出ない', A.doc.getElementById('foe-tag').textContent === '相手',
      A.doc.getElementById('foe-tag').textContent);
    check('改修2：ゲスト側でも相手名はホスト名で、タグは「相手」',
      B.doc.getElementById('foe-name').textContent === 'そら' && B.doc.getElementById('foe-tag').textContent === '相手');

    // --- 改修2：CPU対戦では「CPU」タグが出る ---
    const C = loadPage(PORT);
    C.doc.getElementById('btn-mode-cpu').click();
    check('改修2：CPU対戦では相手名・タグとも「CPU」になる',
      C.doc.getElementById('foe-name').textContent === 'CPU' && C.doc.getElementById('foe-tag').textContent === 'CPU');

    // --- 改修3：編集画面のデッキ検証と保存 ---
    const D = loadPage(PORT);
    D.T.openEditor();
    check('編集：初期状態（標準デッキ）は合計30枚で問題なし',
      D.doc.getElementById('deck-total').textContent.includes('30 / 30') && D.T.deckProblems().length === 0,
      D.doc.getElementById('deck-total').textContent);
    D.T.setDeckCount('slime', 2); // 合計29枚
    check('編集：29枚では保存できない理由（30枚ちょうど）が表示される',
      D.T.deckProblems().some(p => p.includes('30枚')) && D.doc.getElementById('deck-msg').textContent.includes('30枚'));
    check('編集：29枚では保存が拒否され、保存データも作られない',
      D.T.saveEditor() === false && D.T.loadSavedRaw() === null);
    D.T.setDeckCount('slime', 4); // 合計31枚・同名4枚
    check('編集：同名4枚は上限超過として理由が表示される',
      D.T.deckProblems().some(p => p.includes('最大3枚')));
    check('編集：上限超過では保存が拒否される', D.T.saveEditor() === false && D.T.loadSavedRaw() === null);
    D.T.setDeckCount('slime', 3); // 合計30枚に戻す
    check('編集：30枚・同名3枚以内なら保存できる',
      D.T.saveEditor() === true && D.T.loadSavedRaw() !== null && D.T.loadSavedRaw().deck.length === 30);
    // 読み込み（インポート）でカード名を変更 → 保存 → 反映確認
    const importData = JSON.parse(JSON.stringify(D.T.loadSavedRaw()));
    importData.cards.wolf.name = 'オオカミ改';
    check('編集：JSONの読み込みができる', D.T.importEditorData(JSON.stringify(importData)) === true);
    check('編集：読み込んだ内容を保存すると保存データに反映される',
      D.T.saveEditor() === true && D.T.loadSavedRaw().cards.wolf.name === 'オオカミ改');
    check('編集：保存データはカスタムとして解決される', D.T.resolveLoadoutL(D.T.loadSavedRaw()).custom === true);
    check('編集：壊れたJSONは読み込みを拒否される', D.T.importEditorData('{broken') === false);
    D.T.resetEditor();
    check('編集：標準に戻すと保存データが消える', D.T.loadSavedRaw() === null);

    // --- 改修3：カスタムデッキのオンライン持ち込み ---
    const customCards = {};
    {
      // 標準カードを全て「改」名にし、10種×3枚のデッキを組む
      const src = JSON.parse(JSON.stringify(D.T.resolveLoadoutL(null).cards));
      delete src.slime_token;
      for (const id of Object.keys(src)) { src[id].name = src[id].name + '改'; customCards[id] = src[id]; }
    }
    const customDeck = ['slime', 'goblin', 'wolf', 'knight', 'fairy', 'skeleton', 'assassin', 'mage', 'treant', 'unicorn']
      .flatMap(id => [id, id, id]);
    const storageE = makeLocalStorage();
    storageE.setItem('mb_custom_v1', JSON.stringify({ cards: customCards, deck: customDeck }));
    const E = loadPage(PORT, storageE);
    E.doc.getElementById('oname').value = 'カスタム使い';
    E.doc.getElementById('btn-create-room').click();
    await until(() => E.T.cur && E.T.cur.me, 8000, 'カスタムホストの入室');
    const codeE = E.doc.getElementById('wait-code').textContent;
    check('改修3：カスタム保存済みでルーム作成すると customDeck=true になる', E.T.cur.me.customDeck === true);
    check('改修3：対戦開始前は手札を配らない', E.T.cur.me.hand.length === 0);
    const F = loadPage(PORT);
    F.doc.getElementById('oname').value = '標準使い';
    F.doc.getElementById('ocode').value = codeE;
    F.doc.getElementById('btn-join-room').click();
    await until(() => F.T.cur && F.T.cur.phase === 'playing', 8000, 'カスタム対戦の開始');
    check('改修3：標準側は customDeck=false のまま対戦できる', F.T.cur.me.customDeck === false);
    check('改修3：自分の手札が編集後カードになっている',
      E.T.cur.me.hand.length >= 4 && E.T.cur.me.hand.every(c => c.name.endsWith('改')),
      E.T.cur.me.hand.map(c => c.name).join(','));
    check('改修3：カスタム対戦でも相手の手札は見えない（枚数のみ）',
      !('hand' in F.T.cur.foe) && F.T.cur.foe.handCount === E.T.cur.me.hand.length);
    check('改修3：自分の画面ではカスタムデッキ表示が出る',
      E.doc.getElementById('me-tag').textContent.includes('カスタムデッキ'), E.doc.getElementById('me-tag').textContent);

    // --- 改修3：不正な保存データはフォールバック＋通知 ---
    const storageG = makeLocalStorage();
    storageG.setItem('mb_custom_v1', JSON.stringify({ cards: { wolf: { type: 'follower', name: 'x', cost: 1, atk: 1, hp: 1 } }, deck: ['wolf'] }));
    const G = loadPage(PORT, storageG);
    G.doc.getElementById('btn-create-room').click();
    await until(() => G.doc.getElementById('toast').textContent.includes('標準デッキ'), 8000, 'フォールバック通知');
    check('改修3：不正な保存データでは標準デッキにフォールバックし、本人に通知される',
      G.doc.getElementById('toast').textContent.includes('標準デッキで対戦します'),
      G.doc.getElementById('toast').textContent);
    check('改修3：フォールバック後は customDeck=false', G.T.cur && G.T.cur.me.customDeck === false);

    // --- カード作成：作成ボタンで種類を増やし、編集してデッキに組み込んで保存 ---
    const H = loadPage(PORT);
    H.T.openEditor();
    const kinds0 = Object.keys(H.T.getEditState().cards).length;
    H.doc.getElementById('btn-add-follower').click();
    const stH1 = H.T.getEditState();
    const fIds = Object.keys(stH1.cards).filter(id => id.startsWith('custom_'));
    check('作成：モンスター作成ボタンで新しいカードが1種増える',
      Object.keys(stH1.cards).length === kinds0 + 1 && fIds.length === 1);
    const nid = fIds[0];
    check('作成：新規IDはサーバーで通る形式で、標準IDと衝突しない',
      /^custom_[a-zA-Z0-9_-]+$/.test(nid) && nid.length <= 64 && !['slime', 'wolf', 'dragon'].includes(nid), nid);
    check('作成：初期値はコスト2・攻撃2・体力2・効果なしのモンスター',
      stH1.cards[nid].type === 'follower' && stH1.cards[nid].cost === 2 && stH1.cards[nid].atk === 2 && stH1.cards[nid].hp === 2
      && !stH1.cards[nid].fanfare && !stH1.cards[nid].lastwords && !stH1.cards[nid].ward && !stH1.cards[nid].rush);
    check('作成：新規カードはデッキ0枚から始まる（合計30枚は崩れない）',
      stH1.counts[nid] === 0 && H.T.deckProblems().length === 0);
    H.doc.getElementById('btn-add-spell').click();
    const sIds = Object.keys(H.T.getEditState().cards).filter(id => id.startsWith('custom_') && id !== nid);
    check('作成：スペル作成ボタンでも新しいカードが増える',
      sIds.length === 1 && H.T.getEditState().cards[sIds[0]].type === 'spell');
    // 名前を編集 → デッキに3枚組み込む（スライム3枚と入れ替え）→ 保存
    H.doc.getElementById(`edf-${nid}-name`).value = 'テストモンスター';
    H.T.setDeckCount(nid, 3);
    H.T.setDeckCount('slime', 0);
    check('作成：作成したカードをデッキに入れて保存できる',
      H.T.saveEditor() === true && !!H.T.loadSavedRaw().cards[nid]);
    check('作成：保存時にフォームで編集した名前が反映される',
      H.T.loadSavedRaw().cards[nid].name === 'テストモンスター', H.T.loadSavedRaw().cards[nid].name);
    check('作成：保存デッキに作成カードが3枚入っている',
      H.T.loadSavedRaw().deck.filter(x => x === nid).length === 3);
    check('作成：保存データはクライアント側サニタイズを通る（カードが残る）',
      !!H.T.sanitizeCardSetL(H.T.loadSavedRaw().cards)[nid]);

    // --- 複製・削除 ---
    const I2 = loadPage(PORT);
    I2.T.openEditor();
    const dupId = I2.T.duplicateCard('wolf');
    check('複製：複製すると新しいIDのカードが増える',
      !!dupId && dupId !== 'wolf' && !!I2.T.getEditState().cards[dupId], dupId || '');
    check('複製：名前は「○○ のコピー」になり、能力は元のまま',
      I2.T.getEditState().cards[dupId].name === 'オオカミ のコピー' && I2.T.getEditState().cards[dupId].atk === 3
      && I2.T.getEditState().cards[dupId].cost === 2);
    check('複製：複製したカードはデッキ0枚から始まる', I2.T.getEditState().counts[dupId] === 0);
    check('削除：削除するとカード本体とデッキ枚数が消える',
      I2.T.deleteCard('slime') === true && !I2.T.getEditState().cards.slime && I2.T.getEditState().counts.slime === undefined);
    check('削除：デッキに入っていたカード（3枚）を消すと合計が30枚未満になり理由が表示される',
      I2.T.deckProblems().some(p => p.includes('30枚')) && I2.doc.getElementById('deck-msg').textContent.includes('30枚'));
    check('削除：存在しないカードの削除は失敗する', I2.T.deleteCard('no_such_card') === false);
    check('削除：トークンは編集画面に存在しない（編集・削除の対象にならない）',
      I2.T.getEditState().cards.slime_token === undefined && I2.T.deleteCard('slime_token') === false);

    // --- IDの衝突回避と64種上限（クライアント） ---
    const madeIds = new Set();
    for (let i = 0; i < 5; i++) madeIds.add(I2.T.createCard('follower'));
    check('作成：連続で作成してもIDは衝突しない（5回とも別ID）',
      madeIds.size === 5 && [...madeIds].every(id => /^[a-zA-Z0-9_-]{1,64}$/.test(id)));
    let guard = 0;
    while (Object.keys(I2.T.getEditState().cards).length < 256 && guard++ < 300) I2.T.createCard('follower');
    check('作成：カードは最大256種まで（上限では作成できない）',
      Object.keys(I2.T.getEditState().cards).length === 256 && I2.T.createCard('follower') === null
      && I2.doc.getElementById('editor-status').textContent.includes('最大256種'),
      I2.doc.getElementById('editor-status').textContent);

    // --- 作成したカード入りの保存デッキでオンライン持ち込み ---
    const cardsJ = {};
    {
      const src = JSON.parse(JSON.stringify(H.T.resolveLoadoutL(null).cards));
      delete src.slime_token;
      for (const id of Object.keys(src)) cardsJ[id] = src[id];
      cardsJ['custom_client1'] = { type: 'follower', name: 'クライアント作', icon: '🦖', color: '#225577', cost: 2, atk: 2, hp: 2, text: '自作カード。' };
    }
    const deckJ = ['slime', 'goblin', 'wolf', 'knight', 'fairy', 'skeleton', 'assassin', 'mage', 'treant', 'unicorn']
      .flatMap(id => [id, id, id]);
    deckJ[0] = 'custom_client1'; deckJ[1] = 'custom_client1'; deckJ[2] = 'custom_client1'; // slime×3 → 自作×3
    const storageJ = makeLocalStorage();
    storageJ.setItem('mb_custom_v1', JSON.stringify({ cards: cardsJ, deck: deckJ }));
    const J = loadPage(PORT, storageJ);
    check('作成：自作カード入りの保存デッキはロビー表示でカスタムデッキと分かる',
      J.T.savedDeckLabel().includes('カスタムデッキ'), J.T.savedDeckLabel());
    J.doc.getElementById('oname').value = '作成者';
    J.doc.getElementById('btn-create-room').click();
    await until(() => J.T.cur && J.T.cur.me, 8000, '自作カード持ち込みの入室');
    check('作成：自作カード入りの保存デッキでオンライン対戦に持ち込める（customDeck=true）',
      J.T.cur.me.customDeck === true);

    // --- 無効な保存デッキ（削除等で成立しなくなった想定）は分かる表示になる ---
    const storageK = makeLocalStorage();
    storageK.setItem('mb_custom_v1', JSON.stringify({ cards: cardsJ, deck: deckJ.slice(0, 29) })); // 29枚＝不成立
    const K = loadPage(PORT, storageK);
    check('削除後など無効になった保存デッキは、ロビー表示で「使えないため」と分かる',
      K.T.savedDeckLabel().includes('使えないため'), K.T.savedDeckLabel());

    // --- 複数効果：編集画面で効果を追加・削除でき、保存データに反映される ---
    const L2 = loadPage(PORT);
    L2.T.openEditor();
    check('複数効果：初期状態ではフェアリーのファンファーレは1行（ドロー）',
      L2.T.getFxRows('fairy', 'ff').length === 1 && L2.T.getFxRows('fairy', 'ff')[0].kind === 'draw');
    check('複数効果：効果を追加できる（1行→2行）',
      L2.T.addFxRow('fairy', 'ff') === true && L2.T.getFxRows('fairy', 'ff').length === 2);
    L2.doc.getElementById('edf-fairy-ff-1-kind').value = 'dmgLeader';
    L2.doc.getElementById('edf-fairy-ff-1-val').value = '2';
    check('複数効果：2つの効果を持つカードを保存できる', L2.T.saveEditor() === true);
    check('複数効果：保存データに両方の効果が入っている',
      L2.T.loadSavedRaw().cards.fairy.fanfare.draw === 1 && L2.T.loadSavedRaw().cards.fairy.fanfare.dmgLeader === 2,
      JSON.stringify(L2.T.loadSavedRaw().cards.fairy.fanfare));
    check('複数効果：効果を外すと保存データからも消える',
      L2.T.removeFxRow('fairy', 'ff', 1) === true && L2.T.saveEditor() === true &&
      L2.T.loadSavedRaw().cards.fairy.fanfare.dmgLeader === undefined && L2.T.loadSavedRaw().cards.fairy.fanfare.draw === 1);
    check('複数効果：スペルにも効果を追加できる',
      L2.T.addFxRow('smite', 'fx') === true && L2.T.getFxRows('smite', 'fx').length === 2);

    // --- マイナス効果：編集画面でマイナス値を保存でき、サニタイズでも保持される ---
    L2.doc.getElementById('edf-mage-ff-0-val').value = '-3';
    check('マイナス効果：マイナスの数値を保存できる',
      L2.T.saveEditor() === true && L2.T.loadSavedRaw().cards.mage.fanfare.dmgLeader === -3,
      JSON.stringify(L2.T.loadSavedRaw().cards.mage.fanfare));
    check('マイナス効果：クライアント側サニタイズでもマイナスが保持される',
      L2.T.sanitizeCardSetL(L2.T.loadSavedRaw().cards).mage.fanfare.dmgLeader === -3);
    check('マイナス効果：説明文では回復に反転する',
      L2.T.describeFxL({ dmgLeader: -3 }).some(t => t.includes('回復')));

    // --- デッキ欄レイアウト：上部にデッキ内カード、下部に全カード ---
    const N2 = loadPage(PORT);
    N2.T.openEditor();
    check('レイアウト：上部のデッキ欄にデッキ内カードだけが並ぶ（スライム・ドラゴンが見える）',
      N2.doc.getElementById('editor-deck-list').innerHTML.includes('スライム') &&
      N2.doc.getElementById('editor-deck-list').innerHTML.includes('ドラゴン'));
    check('レイアウト：デッキ欄の合計表示が30枚になっている',
      N2.doc.getElementById('deck-sec-total').textContent === '30',
      N2.doc.getElementById('deck-sec-total').textContent);
    N2.T.setDeckCount('dragon', 0);
    N2.T.refreshDeckSection();
    check('レイアウト：デッキから外したカードは上部のデッキ欄から消える',
      !N2.doc.getElementById('editor-deck-list').innerHTML.includes('ドラゴン') &&
      N2.doc.getElementById('editor-deck-list').innerHTML.includes('スライム'));
    check('レイアウト：外したカードも下部の全カード一覧には残る',
      N2.doc.getElementById('editor-list').innerHTML.includes('ドラゴン'));
    check('レイアウト：デッキ欄の合計表示も連動する（30→29）',
      N2.doc.getElementById('deck-sec-total').textContent === '29',
      N2.doc.getElementById('deck-sec-total').textContent);

    // --- デッキ内カードの内容・効果表示（概要＋詳細モーダル＋ツールチップ） ---
    {
      const D2 = loadPage(PORT);
      D2.T.openEditor();
      const deckHtml = D2.doc.getElementById('editor-deck-list').innerHTML;
      check('デッキ詳細：デッキ欄の各行に詳細ボタンと効果ツールチップ（data-tip）が付く',
        deckHtml.includes('data-detail="dragon"') && deckHtml.includes('data-tip=') &&
        deckHtml.includes('詳細 ›'));
      check('デッキ詳細：デッキ欄にコスト・スタッツ・効果の大まかな内容が出る',
        deckHtml.includes('コスト6') && deckHtml.includes('攻撃5 / 体力5') &&
        deckHtml.includes('相手モンスター全体に2ダメージ'));
      check('デッキ詳細：詳細を開くと名前・コスト・スタッツ・効果全文・枚数が見える',
        D2.T.showCardDetail('dragon') === true &&
        !D2.doc.getElementById('overlay-card-detail').classList.contains('hidden') &&
        D2.doc.getElementById('card-detail-name').textContent === 'ドラゴン' &&
        D2.doc.getElementById('card-detail-meta').textContent.includes('コスト6') &&
        D2.doc.getElementById('card-detail-meta').textContent.includes('攻撃5 / 体力5') &&
        D2.doc.getElementById('card-detail-meta').textContent.includes('デッキに1枚') &&
        D2.doc.getElementById('card-detail-fx').innerHTML.includes('相手モンスター全体に2ダメージ'));
      D2.doc.getElementById('btn-card-detail-close').click();
      check('デッキ詳細：閉じるボタンで詳細モーダルが閉じる',
        D2.doc.getElementById('overlay-card-detail').classList.contains('hidden'));
      // 編集中の入力も詳細に反映される
      D2.doc.getElementById('edf-dragon-name').value = '改ドラゴン';
      D2.doc.getElementById('edf-dragon-cost').value = '7';
      check('デッキ詳細：編集中の名前・コスト変更が詳細に反映される',
        D2.T.showCardDetail('dragon') === true &&
        D2.doc.getElementById('card-detail-name').textContent === '改ドラゴン' &&
        D2.doc.getElementById('card-detail-meta').textContent.includes('コスト7'));
      D2.T.closeCardDetail();
      // 謎メンツ／みんなのカードのタブでもデッキ欄は常時表示で詳細が見える
      D2.T.importNazoCard('nz_red_dokugan', false);
      D2.T.setDeckCount('nz_red_dokugan', 1);
      D2.T.refreshDeckSection();
      D2.doc.getElementById('tab-nazo').click();
      check('デッキ詳細：謎メンツタブでもデッキ欄から色・効果つき詳細が見える',
        D2.T.showCardDetail('nz_red_dokugan') === true &&
        D2.doc.getElementById('card-detail-meta').textContent.includes('赤属性') &&
        D2.doc.getElementById('card-detail-fx').innerHTML.length > 0);
      D2.T.closeCardDetail();
      D2.doc.getElementById('tab-shared').click();
      check('デッキ詳細：みんなのカードタブでもデッキ欄の詳細ボタンが残る',
        D2.doc.getElementById('editor-deck-list').innerHTML.includes('data-detail="nz_red_dokugan"') &&
        D2.T.showCardDetail('nz_red_dokugan') === true);
      D2.T.closeCardDetail();
    }

    // --- 破壊効果：撲する鎧の登場時破壊が編集保存で消えない ---
    {
      const E2 = loadPage(PORT);
      E2.T.openEditor();
      E2.T.importNazoCard('nz_green_nagusuru', false);
      E2.T.setDeckCount('nz_green_nagusuru', 1);
      E2.T.setDeckCount('dragon', 0);
      check('破壊効果：編集画面のファンファーレ行に「対象の相手モンスターを破壊」が選択済みで出る',
        E2.doc.getElementById('editor-list').innerHTML.includes('value="destroyTarget" selected'));
      check('破壊効果：撲する鎧を保存できる', E2.T.saveEditor() === true);
      const saved = E2.T.loadSavedRaw().cards.nz_green_nagusuru;
      check('破壊効果：保存データに登場時の相手1体破壊が残る',
        !!saved && !!saved.fanfare && saved.fanfare.destroyTarget === true &&
        saved.fanfare.loseMaxEnergy === 1,
        JSON.stringify(saved && saved.fanfare));
      // 付与ラストワード内の破壊も編集画面で選べて保存で消えない
      check('破壊効果：付与の内側に「相手モンスターを選んで破壊」を選べる',
        E2.T.addFxRow('heal', 'fx', 'grantLastwords') === true &&
        E2.doc.getElementById('editor-list').innerHTML.includes('value="destroyChoiceFoe">相手モンスターを選んで破壊'));
      const healRows2 = E2.T.getFxRows('heal', 'fx');
      const gIdx2 = healRows2.findIndex(r => r.kind === 'grantLastwords');
      E2.doc.getElementById(`edf-heal-fx-${gIdx2}-gkind`).value = 'destroyChoiceFoe';
      E2.doc.getElementById(`edf-heal-fx-${gIdx2}-gval`).value = '1';
      check('破壊効果：付与内の破壊を保存しても残る',
        E2.T.saveEditor() === true &&
        E2.T.loadSavedRaw().cards.heal.fx.grantLastwords.destroyChoiceFoe === 1,
        JSON.stringify(E2.T.loadSavedRaw().cards.heal.fx));
    }

    // --- 回復効果：全体回復・自己回復・付与内回復が編集画面で選べて保存で消えない ---
    {
      const H2 = loadPage(PORT);
      H2.T.openEditor();
      check('回復効果：スペルに「自分のモンスター全体を回復」を追加できる',
        H2.T.addFxRow('heal', 'fx', 'healAllOwn') === true &&
        H2.doc.getElementById('editor-list').innerHTML.includes('value="healAllOwn" selected'));
      const healAllRows = H2.T.getFxRows('heal', 'fx');
      const haIdx = healAllRows.findIndex(r => r.kind === 'healAllOwn');
      H2.doc.getElementById(`edf-heal-fx-${haIdx}-val`).value = '4';
      check('回復効果：全体回復4を保存しても残る（リーダー回復も残る）',
        H2.T.saveEditor() === true &&
        H2.T.loadSavedRaw().cards.heal.fx.healAllOwn === 4 &&
        H2.T.loadSavedRaw().cards.heal.fx.healLeader === 4,
        JSON.stringify(H2.T.loadSavedRaw().cards.heal.fx));
      check('回復効果：モンスターに「このモンスターを回復」を追加できる',
        H2.T.addFxRow('fairy', 'ff', 'healSelf') === true &&
        H2.doc.getElementById('editor-list').innerHTML.includes('value="healSelf" selected'));
      check('回復効果：自己回復を保存しても残る',
        H2.T.saveEditor() === true &&
        H2.T.loadSavedRaw().cards.fairy.fanfare.healSelf === 1,
        JSON.stringify(H2.T.loadSavedRaw().cards.fairy.fanfare));
      check('回復効果：付与の内側に「自分のモンスター全体を回復」を選べる',
        H2.T.addFxRow('heal', 'fx', 'grantLastwords') === true &&
        H2.doc.getElementById('editor-list').innerHTML.includes('value="healAllOwn">自分のモンスター全体を回復'));
      const grantHealRows = H2.T.getFxRows('heal', 'fx');
      const ghIdx = grantHealRows.findIndex(r => r.kind === 'grantLastwords');
      H2.doc.getElementById(`edf-heal-fx-${ghIdx}-gkind`).value = 'healAllOwn';
      H2.doc.getElementById(`edf-heal-fx-${ghIdx}-gval`).value = '3';
      check('回復効果：付与内の全体回復を保存しても残る',
        H2.T.saveEditor() === true &&
        H2.T.loadSavedRaw().cards.heal.fx.grantLastwords.healAllOwn === 3,
        JSON.stringify(H2.T.loadSavedRaw().cards.heal.fx));
    }

    // --- 召喚数値：編集画面で「出る数」を設定して保存できる ---
    const O2 = loadPage(PORT);
    O2.T.openEditor();
    const treantRows = O2.T.getFxRows('treant', 'lw');
    check('召喚数値：トレントのラストワード行は summon で数値が1（1体）',
      treantRows.length === 1 && treantRows[0].kind === 'summon' && Number(treantRows[0].val) === 1,
      JSON.stringify(treantRows));
    O2.doc.getElementById('edf-treant-lw-0-val').value = '3';
    check('召喚数値：出る数を3に変えて保存すると、保存データの summon が3になる',
      O2.T.saveEditor() === true && O2.T.loadSavedRaw().cards.treant.lastwords.summon === 3,
      JSON.stringify(O2.T.loadSavedRaw().cards.treant.lastwords));
    check('召喚数値：クライアント側サニタイズでも数が保持される',
      O2.T.sanitizeCardSetL(O2.T.loadSavedRaw().cards).treant.lastwords.summon === 3);
    check('召喚数値：説明文が「3体出す」になる',
      O2.T.describeFxL({ summon: 3 }).some(t => t.includes('ミニスライムを3体出す')));

    // --- 付与：編集画面で付与効果を作って保存できる ---
    const P2 = loadPage(PORT);
    P2.T.openEditor();
    check('付与：スペルに付与の行を追加できる',
      P2.T.addFxRow('heal', 'fx', 'grantLastwords') === true);
    const healRows = P2.T.getFxRows('heal', 'fx');
    const grantRow = healRows.find(r => r.kind === 'grantLastwords');
    check('付与：追加した行は付与（初期の内側はリーダーダメージ1）',
      !!grantRow && grantRow.gkind === 'dmgLeader' && Number(grantRow.gval) === 1,
      JSON.stringify(healRows));
    const gIdx = healRows.indexOf(grantRow);
    P2.doc.getElementById(`edf-heal-fx-${gIdx}-gkind`).value = 'draw';
    P2.doc.getElementById(`edf-heal-fx-${gIdx}-gval`).value = '2';
    check('付与：付与内容（ドロー2）を変えて保存できる',
      P2.T.saveEditor() === true &&
      P2.T.loadSavedRaw().cards.heal.fx.grantLastwords.draw === 2,
      JSON.stringify(P2.T.loadSavedRaw().cards.heal.fx));
    check('付与：保存データでは対象が自軍（own）・対象任意に決まる',
      P2.T.resolveLoadoutL(P2.T.loadSavedRaw()).cards.heal.needsTarget === 'own' &&
      P2.T.isTargetOptionalL(P2.T.resolveLoadoutL(P2.T.loadSavedRaw()).cards.heal) === true);
    check('付与：ファンファーレにも付与を付けられる',
      P2.T.addFxRow('fairy', 'ff', 'grantLastwords') === true &&
      P2.T.saveEditor() === true &&
      !!P2.T.loadSavedRaw().cards.fairy.fanfare.grantLastwords);
    check('付与：ラストワード欄に無理に入れても保存時に落とされる（対象を選べないため）',
      P2.T.addFxRow('skeleton', 'lw', 'grantLastwords') === true &&
      P2.T.saveEditor() === true &&
      !P2.T.loadSavedRaw().cards.skeleton.lastwords.grantLastwords);

    // --- 付与：CPU対戦用ローカルエンジンでも発動する ---
    {
      const src = JSON.parse(JSON.stringify(P2.T.resolveLoadoutL(null).cards));
      delete src.slime_token;
      src['gspell'] = { type: 'spell', name: '付与スペル', icon: '🎁', color: '#336699', cost: 1, fx: { grantLastwords: { summon: 2 } }, text: '' };
      const deckSrc = ['slime', 'goblin', 'wolf', 'knight', 'fairy', 'skeleton', 'assassin', 'mage', 'treant', 'unicorn']
        .flatMap(id => [id, id, id]);
      const g = P2.T.localNewGame({ cards: src, deck: deckSrc });
      g.turnCount = 2; // 先攻1ターン目の攻撃禁止を回避
      const me = g.players[0];
      me.energy = 10;
      const wolf = { uid: 777001, defId: 'wolf', atk: 3, hp: 2, maxHp: 2, sick: false, attacked: false, granted: [] };
      me.field.push(wolf);
      me.hand = [{ uid: 777002, defId: 'gspell' }];
      const rp = P2.T.localPlay(g, 0, 0, { side: 'own', uid: 777001 });
      check('付与（ローカル）：スペルで自軍モンスターに付与できる',
        !rp.error && wolf.granted.length === 1 && wolf.granted[0].summon === 2, rp.error || '');
      const view = P2.T.localView(g, 0);
      check('付与（ローカル）：場の表示に付与ラストワードが出る',
        view.me.field[0].fxText.some(t => t.includes('付与')) && view.me.field[0].grantedCount === 1,
        JSON.stringify(view.me.field[0].fxText));
      const golem = { uid: 777003, defId: 'golem', atk: 3, hp: 5, maxHp: 5, sick: false, attacked: false, granted: [] };
      g.players[1].field.push(golem);
      const ra0 = P2.T.localAttack(g, 0, 777001, { type: 'leader' });
      const ra = P2.T.localResolveChoice(g, 1, 0, [777003]); // ゴーレムでブロック
      check('付与（ローカル）：付与したモンスターが倒れるとミニスライムが2体出る',
        !ra.error && me.field.filter(f => f.defId === 'slime_token').length === 2,
        me.field.map(f => f.defId).join(','));
    }

    // --- ツールチップ・先攻表示（対戦画面） ---
    const M2 = loadPage(PORT);
    M2.doc.getElementById('btn-mode-cpu').click();
    check('ツールチップ：手札カードに効果説明（data-tip）が付いている',
      M2.doc.getElementById('hand').innerHTML.includes('data-tip='));
    check('先攻表示：firstPlayer が決まっていて画面に先攻が出る',
      (M2.T.cur.firstPlayer === 0 || M2.T.cur.firstPlayer === 1) &&
      M2.doc.getElementById('first-tag').textContent.includes('先攻'),
      M2.doc.getElementById('first-tag').textContent);

    // --- 謎メンツプリセット：取り込み→デッキ構築→保存→CPU戦 ---
    {
      const N = loadPage(PORT);
      N.T.openEditor();
      const added = N.T.importNazoCards(null);
      check('謎メンツ：全カードを取り込める', added === 144 &&
        Object.keys(N.T.getEditState().cards).length === 19 + 144,
        `added=${added} kinds=${Object.keys(N.T.getEditState().cards).length}`);
      N.T.setNazoFilter('赤');
      check('謎メンツ：色で絞り込んで一覧表示できる',
        N.doc.getElementById('nazo-list').innerHTML.includes('独眼竜') &&
        !N.doc.getElementById('nazo-list').innerHTML.includes('白のポーン'));
      // デッキを謎メンツ10種×3枚に組み替えて保存
      const st = N.T.getEditState();
      for (const id of Object.keys(st.counts)) st.counts[id] = 0;
      const deckIds = Object.keys(N.T.nazoCards()).slice(0, 10);
      for (const id of deckIds) st.counts[id] = 3;
      check('謎メンツ：デッキに入れて保存できる',
        N.T.saveEditor() === true && N.T.loadSavedRaw().deck.length === 30 &&
        N.T.loadSavedRaw().deck.every(id => id.startsWith('nz_')));
      check('謎メンツ：保存データがカスタムとして解決される（属性・効果保持）',
        (() => { const lo = N.T.resolveLoadoutL(N.T.loadSavedRaw());
          return lo.custom === true && lo.cards['nz_red_dokugan'].attr === '赤' &&
            lo.cards['nz_red_dokugan'].doubleAttack === true; })());
      // 全144枚：編集画面で保存しても効果が消えない（needsTargetは導出値なので除外）
      {
        const canon = (o) => {
          if (Array.isArray(o)) return '[' + o.map(canon).join(',') + ']';
          if (o && typeof o === 'object') return '{' + Object.keys(o).sort()
            .filter(k => k !== 'needsTarget')
            .map(k => JSON.stringify(k) + ':' + canon(o[k])).join(',') + '}';
          return JSON.stringify(o);
        };
        const saved = N.T.loadSavedRaw().cards;
        const orig = N.T.nazoCards();
        const normalized = N.T.sanitizeCardSetL(JSON.parse(JSON.stringify(orig)));
        const lost = Object.keys(orig).filter(id => canon(saved[id]) !== canon(normalized[id]));
        check('謎メンツ：全144枚が編集保存で効果を失わない', lost.length === 0,
          lost.map(id => orig[id].name).join(','));
      }
      // CPU戦で使える（ローカルエンジン＝game.js共通）
      const g = N.T.localNewGame(N.T.loadSavedRaw());
      check('謎メンツ：CPU戦の手札が謎メンツカードになる',
        g.players[0].hand.every(c => c.defId.startsWith('nz_')));
      N.doc.getElementById('btn-mode-cpu').click();
      check('謎メンツ：CPU対戦画面が始まる', N.T.cur && N.T.cur.phase === 'playing');
    }

    // --- タブ切り替え：自分のカード／みんなのカード／謎メンツ ---
    {
      const TB = loadPage(PORT);
      TB.T.openEditor();
      const vis = (id) => !TB.doc.getElementById(id).classList.contains('hidden');
      check('タブ：初期表示は自分のカード', TB.T.getEditorTab() === 'mine' &&
        vis('view-mine') && !vis('shared-box') && !vis('nazo-box'));
      TB.doc.getElementById('tab-shared').click();
      check('タブ：みんなのカードは別ページ表示になる', TB.T.getEditorTab() === 'shared' &&
        !vis('view-mine') && vis('shared-box') && !vis('nazo-box'));
      TB.doc.getElementById('tab-nazo').click();
      check('タブ：謎メンツも切り替えて表示できる', TB.T.getEditorTab() === 'nazo' &&
        !vis('view-mine') && !vis('shared-box') && vis('nazo-box') &&
        TB.doc.getElementById('nazo-list').innerHTML.includes('独眼竜'));
      TB.doc.getElementById('tab-mine').click();
      check('タブ：自分のカードに戻れる（デッキ欄は常時表示）', TB.T.getEditorTab() === 'mine' &&
        vis('view-mine') && vis('editor-deck-box'));
    }
    // --- 思想犯の攻撃：CPUのブロック選択がプレイヤーのターン中でも解決する ---
    {
      const B = loadPage(PORT);
      B.doc.getElementById('btn-mode-cpu').click();
      const g = B.T.lg;
      g.turn = 0; g.turnCount = 2; g.pendingChoice = null; g.pendingQueue = [];
      const mk = (uid, defId, atk, hp) => ({ uid, defId, atk, hp, maxHp: hp,
        sick: false, attacked: false, granted: [], revivesUsed: 0, attacksUsed: 0,
        tapped: false, tempAtk: 0, tempHp: 0 });
      // 思想犯相当（1/2）で攻撃し、CPU側にブロック可能なゴーレム（3/5）を置く
      g.players[0].field = [mk(888001, 'slime', 1, 2)];
      g.players[1].field = [mk(888002, 'golem', 3, 5)];
      const ra = B.T.localAttack(g, 0, 888001, { type: 'leader' });
      check('思想犯の攻撃：ブロック選択待ちになる（捨てる選択肢は出ない）',
        !ra.error && !!g.pendingChoice && g.pendingChoice.kind === 'block' &&
        g.pendingChoice.pi === 1 && (!g.pendingQueue || g.pendingQueue.length === 0),
        JSON.stringify(g.pendingChoice));
      B.T.aiStep();
      check('思想犯の攻撃：CPUがブロック選択を解決して戦闘が進む（詰まらない）',
        !g.pendingChoice && g.players[0].field.length === 0 && g.players[1].hp === 20,
        `pending=${JSON.stringify(g.pendingChoice)} hp=${g.players[1].hp}`);
      // 未知の選択種別は「手札から捨てる」表示に落ちない
      const stUnknown = B.T.localView(g, 0);
      stUnknown.pendingChoice = { kind: 'unknownKind', choiceId: 999001, n: 1 };
      B.T.maybeShowPendingChoice(stUnknown);
      check('選択表示：未知の種別は汎用モーダルで出る（捨てる表示にならない）',
        !B.doc.getElementById('overlay-choice').classList.contains('hidden') &&
        B.doc.getElementById('choice-title').textContent === '選択してください' &&
        B.doc.getElementById('choice-options').innerHTML.includes('選択する') &&
        !B.doc.getElementById('choice-options').innerHTML.includes('捨てる'));
      B.T.closeChoiceModal();
      // 選択が拒否されたらモーダルを出し直す（閉じたまま詰まらない）
      g.pendingChoice = { pi: 0, kind: 'discardFromHand', n: 1, choiceId: 999002 };
      g.pendingQueue = [];
      B.T.maybeShowPendingChoice(B.T.localView(g, 0));
      B.T.closeChoiceModal();
      B.T.doChoice(0, [999999999]);
      check('選択表示：不正な手札選択が拒否されてもモーダルが出し直される',
        !!g.pendingChoice && g.pendingChoice.kind === 'discardFromHand' &&
        !B.doc.getElementById('overlay-choice').classList.contains('hidden') &&
        B.doc.getElementById('choice-title').textContent.includes('捨てる'));
      B.T.closeChoiceModal();
      g.pendingChoice = null;
    }
  } catch (e) {
    check('クライアントテスト完了まで到達', false, e.message);
  } finally {
    server.kill();
  }
  console.log(`\n合計: ${passes + failures}件 / 合格 ${passes} / 失敗 ${failures}`);
  console.log(failures === 0 ? '🎉 全テスト合格' : `⚠️ ${failures}件の失敗`);
  process.exit(failures === 0 ? 0 : 1);
})();

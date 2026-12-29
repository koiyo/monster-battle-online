// 「みんなのカード」共有プールのテスト
// 実行: npm run test:shared
// - 単体: 公開・一覧・重複上書き・不正カード拒否・上限・本人だけ削除・ファイル永続化
// - 統合: 実サーバーに2クライアント接続し、Aが公開→Bが取得→Bがデッキ用に取り込む想定の流れ
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const WebSocket = require('ws');
const { SharedCardPool } = require('../shared-cards');

let failures = 0, passes = 0;
function check(label, cond, extra = '') {
  console.log(`${cond ? '✅' : '❌'} ${label}${extra ? ' — ' + extra : ''}`);
  if (cond) passes++; else failures++;
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const TOK_A = 'owner_token_aaaaaaaaaaaa';
const TOK_B = 'owner_token_bbbbbbbbbbbb';
const card1 = { type: 'follower', name: 'テストドラゴン', icon: '🐲', color: '#b03a2e', cost: 5, atk: 4, hp: 4, fanfare: { dmgLeader: 2 }, text: 'テスト' };

// ===== 単体テスト =====
{
  const pool = new SharedCardPool({ maxTotal: 3, maxPerOwner: 2 });
  const r1 = pool.publish({ author: 'あさお', ownerToken: TOK_A, sourceId: 'custom_1', card: card1 });
  check('カードを公開できる', r1.ok && !!r1.shareId);
  const listB = pool.list(TOK_B);
  check('他の人が一覧で見られる（作成者名付き）', listB.length === 1 && listB[0].author === 'あさお' && listB[0].card.name === 'テストドラゴン');
  check('他人のカードは mine=false、自分のカードは mine=true',
    listB[0].mine === false && pool.list(TOK_A)[0].mine === true);
  check('一覧に所有トークン情報が含まれない', !JSON.stringify(listB).includes('ownerHash') && !JSON.stringify(listB).includes(TOK_A));

  const r2 = pool.publish({ author: 'あさお', ownerToken: TOK_A, sourceId: 'custom_1', card: { ...card1, atk: 6 } });
  check('同じカードの再公開は重複せず上書き更新される',
    r2.ok && r2.updated && pool.list(TOK_A).length === 1 && pool.list(TOK_A)[0].card.atk === 6);

  check('名前のないカードは拒否される',
    !!pool.publish({ author: 'x', ownerToken: TOK_A, sourceId: 'c2', card: { type: 'follower', name: '' } }).error);
  check('種類が不正なカードは拒否される',
    !!pool.publish({ author: 'x', ownerToken: TOK_A, sourceId: 'c3', card: { type: 'weapon', name: '剣' } }).error);
  check('トークンは公開できない',
    !!pool.publish({ author: 'x', ownerToken: TOK_A, sourceId: 'slime_token', card: card1 }).error);
  const clamped = pool.publish({ author: 'x', ownerToken: TOK_B, sourceId: 'c9',
    card: { type: 'follower', name: '強すぎ', cost: 99, atk: 999, hp: 999, fanfare: { dmgLeader: 999 } } });
  const clampedCard = pool.list(TOK_B).find(c => c.shareId === clamped.shareId).card;
  check('極端な数値はサニタイズで上限に丸められる',
    clampedCard.cost === 20 && clampedCard.atk === 15 && clampedCard.hp === 20 && clampedCard.fanfare.dmgLeader === 10);

  // 上限: maxPerOwner=2, maxTotal=3（現在 A=1, B=1）
  pool.publish({ author: 'あさお', ownerToken: TOK_A, sourceId: 'custom_2', card: { ...card1, name: '2枚目' } });
  check('1人あたりの上限を超えると拒否される',
    !!pool.publish({ author: 'あさお', ownerToken: TOK_A, sourceId: 'custom_3', card: { ...card1, name: '3枚目' } }).error);
  check('全体の上限を超えると拒否される',
    !!pool.publish({ author: 'y', ownerToken: 'owner_token_cccccccccccc', sourceId: 'c1', card: { ...card1, name: '全体超過' } }).error);

  const shareId = pool.list(TOK_A).find(c => c.mine).shareId;
  check('他人の公開カードは削除できない', !!pool.remove({ shareId, ownerToken: TOK_B }).error);
  check('自分の公開カードは削除できる', pool.remove({ shareId, ownerToken: TOK_A }).ok);
}

// ファイル永続化
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-shared-'));
  const file = path.join(dir, 'shared.json');
  const p1 = new SharedCardPool({ file });
  p1.publish({ author: 'あさお', ownerToken: TOK_A, sourceId: 'custom_1', card: card1 });
  const p2 = new SharedCardPool({ file });
  check('ファイル保存され、再読み込みで復元される',
    p2.list(TOK_B).length === 1 && p2.list(TOK_B)[0].card.name === 'テストドラゴン');
  fs.rmSync(dir, { recursive: true, force: true });
}

// ===== 統合テスト（実サーバー＋2クライアント） =====
const PORT = 3471;
function client() {
  const ws = new WebSocket(`ws://localhost:${PORT}`);
  const c = { ws, inbox: [], waiters: [] };
  ws.on('message', (d) => {
    const m = JSON.parse(d);
    c.inbox.push(m);
    c.waiters = c.waiters.filter(w => !w(m));
  });
  c.waitFor = (pred, timeout = 8000) => new Promise((resolve, reject) => {
    const found = c.inbox.find(pred);
    if (found) return resolve(found);
    const w = (m) => { if (pred(m)) { clearTimeout(t); resolve(m); return true; } return false; };
    const t = setTimeout(() => reject(new Error('timeout')), timeout);
    c.waiters.push(w);
  });
  c.send = (o) => ws.send(JSON.stringify(o));
  c.open = new Promise(r => ws.on('open', r));
  return c;
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-shared-srv-'));
  const server = spawn('node', ['server.js'], {
    env: { ...process.env, PORT, SHARED_CARDS_FILE: path.join(dir, 'shared.json') },
    stdio: 'pipe', cwd: path.join(__dirname, '..'),
  });
  try {
    await sleep(900);
    const A = client(); await A.open;
    const B = client(); await B.open;

    A.send({ type: 'share_publish', author: 'あさお', ownerToken: TOK_A, sourceId: 'custom_1', card: card1 });
    const pub = await A.waitFor(m => m.type === 'share_published');
    check('WebSocket経由で公開できる', !!pub.shareId);

    B.send({ type: 'share_list', ownerToken: TOK_B });
    const list = await B.waitFor(m => m.type === 'share_list' && m.cards.length === 1);
    check('別クライアントが公開カードを取得できる',
      list.cards[0].card.name === 'テストドラゴン' && list.cards[0].author === 'あさお' && list.cards[0].mine === false);

    // 取得したカード定義がデッキ持ち込み検証（サニタイズ）を通ること＝取り込んで対戦に使える
    const game = require('../game');
    const set = game.sanitizeCardSet({ imported_1: list.cards[0].card });
    check('取得したカードは取り込み用サニタイズを通る', !!set && set.imported_1.name === 'テストドラゴン');

    B.send({ type: 'share_publish', author: 'わるい人', ownerToken: TOK_B, sourceId: 'x', card: { type: 'follower', name: '' } });
    const err = await B.waitFor(m => m.type === 'share_error');
    check('不正カードの公開はサーバーが拒否する', !!err.message);

    B.send({ type: 'share_delete', shareId: pub.shareId, ownerToken: TOK_B });
    const err2 = await B.waitFor(m => m.type === 'share_error' && /自分の/.test(m.message));
    check('他人のカード削除はサーバーが拒否する', !!err2);

    A.send({ type: 'share_delete', shareId: pub.shareId, ownerToken: TOK_A });
    await A.waitFor(m => m.type === 'share_deleted');
    B.send({ type: 'share_list', ownerToken: TOK_B });
    const list2 = await B.waitFor(m => m.type === 'share_list' && m.cards.length === 0, 8000).catch(() => null);
    check('本人が削除すると一覧から消える', !!list2);

    A.ws.close(); B.ws.close();
  } finally {
    server.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(`\n結果: ${passes}件合格 / ${failures}件失敗`);
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

// 複数ルーム同時進行テスト：3ルーム（6クライアント）が干渉しないことを確認
// 実行: npm run test:multi
const { spawn } = require('child_process');
const WebSocket = require('ws');

const PORT = 3468;
const URL = `ws://localhost:${PORT}`;
let failures = 0;
let passes = 0;
function check(label, cond, extra = '') {
  console.log(`${cond ? '✅' : '❌'} ${label}${extra ? ' — ' + extra : ''}`);
  if (cond) passes++; else failures++;
}

function client() {
  const ws = new WebSocket(URL);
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
    const t = setTimeout(() => reject(new Error('timeout waiting for message')), timeout);
    c.waiters.push(w);
  });
  c.send = (o) => ws.send(JSON.stringify(o));
  c.open = new Promise(r => ws.on('open', r));
  return c;
}
const latestState = (c) => [...c.inbox].reverse().find(m => m.type === 'state' || m.type === 'joined');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
  const server = spawn('node', ['server.js'], { env: { ...process.env, PORT }, stdio: 'pipe', cwd: __dirname + '/..' });
  const all = [];
  try {
    await sleep(900);

    // 3ルームを並行して作成・参加
    const rooms = [];
    for (let r = 0; r < 3; r++) {
      const A = client(); await A.open; all.push(A);
      A.send({ type: 'create', name: `ルーム${r}の先手` });
      const jA = await A.waitFor(m => m.type === 'joined');
      const B = client(); await B.open; all.push(B);
      B.send({ type: 'join', code: jA.code, name: `ルーム${r}の後手` });
      const jB = await B.waitFor(m => m.type === 'joined');
      await A.waitFor(m => m.type === 'state' && m.state.phase === 'playing');
      rooms.push({ code: jA.code, A, B });
    }
    check('3ルームとも対戦開始できた', rooms.every(r => latestState(r.A).state.phase === 'playing'));
    check('ルームコードが重複していない', new Set(rooms.map(r => r.code)).size === 3,
      rooms.map(r => r.code).join(', '));
    check('各ルームで自分の名前だけが見えている（他ルームの名前が混ざらない）',
      rooms.every((r, i) => latestState(r.A).state.me.name === `ルーム${i}の先手` && latestState(r.A).state.foe.name === `ルーム${i}の後手`));
    check('どのルームでも相手の手札は見えない（枚数のみ）',
      rooms.every(r => !('hand' in latestState(r.A).state.foe) && (latestState(r.A).state.foe.handCount === 4 || latestState(r.A).state.foe.handCount === 5)));

    // 先攻はランダムなので、各ルームで「いま手番のクライアント」を動的に掴む
    const turnPair = (r) => {
      const sA = latestState(r.A).state;
      return sA.isMyTurn ? { cur: r.A, oth: r.B } : { cur: r.B, oth: r.A };
    };
    const initialTurn = rooms.map(r => latestState(r.A).state.isMyTurn); // A視点の初期手番

    // ルーム0だけ進行させる（手番側が出せるフォロワーを出すかターン終了）
    const r0 = rooms[0];
    const p0 = turnPair(r0);
    const s0 = latestState(p0.cur).state;
    const idx = s0.me.hand.findIndex(c => c.type === 'follower' && c.cost <= s0.me.energy);
    if (idx >= 0) p0.cur.send({ type: 'play', handIndex: idx });
    p0.cur.send({ type: 'end' });
    await p0.oth.waitFor(m => m.type === 'state' && m.state.isMyTurn);
    await sleep(300);

    check('ルーム0は進行した（相手のターンに移った）', latestState(p0.oth).state.isMyTurn === true);
    check('ルーム1は影響を受けていない（初期手番のまま・HP20・場は空）',
      latestState(rooms[1].A).state.isMyTurn === initialTurn[1] &&
      latestState(rooms[1].A).state.me.hp === 20 &&
      latestState(rooms[1].A).state.foe.hp === 20 &&
      latestState(rooms[1].A).state.me.field.length === 0 &&
      (latestState(rooms[1].A).state.me.hand.length === 4 ||
       latestState(rooms[1].A).state.me.hand.length === 5));
    check('ルーム2も影響を受けていない（初期手番のまま・HP20）',
      latestState(rooms[2].A).state.isMyTurn === initialTurn[2] &&
      latestState(rooms[2].A).state.me.hp === 20 &&
      latestState(rooms[2].A).state.foe.hp === 20);

    // ルーム1・2も独立に進行できる
    const p1 = turnPair(rooms[1]);
    p1.cur.send({ type: 'end' });
    await p1.oth.waitFor(m => m.type === 'state' && m.state.isMyTurn);
    check('ルーム1も独立に進行できる', latestState(p1.oth).state.isMyTurn === true);
    check('その間ルーム2はまだ初期手番のまま', latestState(rooms[2].A).state.isMyTurn === initialTurn[2]);
  } catch (e) {
    check('テスト完了まで到達', false, e.message);
  } finally {
    all.forEach(c => { try { c.ws.close(); } catch { } });
    server.kill();
  }
  console.log(`\n合計: ${passes + failures}件 / 合格 ${passes} / 失敗 ${failures}`);
  console.log(failures === 0 ? '🎉 全テスト合格' : `⚠️ ${failures}件の失敗`);
  process.exit(failures === 0 ? 0 : 1);
})();
